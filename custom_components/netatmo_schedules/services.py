"""Actions d'écriture des plannings Netatmo (création, modification, copie)."""

from __future__ import annotations

from dataclasses import dataclass
import logging
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv

from .const import (
    API_CREATE_SCHEDULE,
    API_SYNC_SCHEDULE,
    DOMAIN,
    SERVICE_COPY_SCHEDULE,
    SERVICE_CREATE_SCHEDULE,
    SERVICE_UPDATE_SCHEDULE,
)
from .coordinator import get_netatmo_data_handlers
from .schedule_builder import (
    ENCODINGS,
    ScheduleValidationError,
    ZoneLookup,
    api_error,
    apply_zone_changes,
    build_new_zones,
    build_request_params,
    build_timetable,
    check_temperature,
    normalize,
    parse_days,
    schedule_to_api,
    validate_schedule,
)

_LOGGER = logging.getLogger(__name__)

ROOMS_SCHEMA = vol.Schema({cv.string: vol.Coerce(float)})

NEW_ZONE_SCHEMA = vol.Schema(
    {
        vol.Required("name"): cv.string,
        vol.Optional("type"): vol.Any(int, cv.string),
        vol.Optional("temperature"): vol.Coerce(float),
        vol.Optional("rooms"): ROOMS_SCHEMA,
    }
)
ZONE_CHANGE_SCHEMA = vol.Schema(
    {
        vol.Required("zone"): vol.Any(int, cv.string),
        vol.Optional("name"): cv.string,
        vol.Optional("type"): vol.Any(int, cv.string),
        vol.Optional("temperature"): vol.Coerce(float),
        vol.Optional("rooms"): ROOMS_SCHEMA,
    }
)
DAYS_SCHEMA = vol.Schema({cv.string: vol.Any(cv.string, [cv.string])})

CREATE_SCHEMA = vol.Schema(
    {
        vol.Required("name"): cv.string,
        vol.Required("zones"): vol.All(cv.ensure_list, [NEW_ZONE_SCHEMA]),
        vol.Required("days"): DAYS_SCHEMA,
        vol.Optional("away_temp", default=12): vol.Coerce(float),
        vol.Optional("hg_temp", default=7): vol.Coerce(float),
        vol.Optional("home_id"): cv.string,
        vol.Optional("encoding", default="json"): vol.In(ENCODINGS),
    }
)
UPDATE_SCHEMA = vol.Schema(
    {
        vol.Required("schedule"): cv.string,
        vol.Optional("new_name"): cv.string,
        vol.Optional("zones"): vol.All(cv.ensure_list, [ZONE_CHANGE_SCHEMA]),
        vol.Optional("days"): DAYS_SCHEMA,
        vol.Optional("away_temp"): vol.Coerce(float),
        vol.Optional("hg_temp"): vol.Coerce(float),
        # pyatmo (async_sync_schedule) envoie home_id/schedule_id/name en query string
        vol.Optional("encoding", default="query_json"): vol.In(ENCODINGS),
    }
)
COPY_SCHEMA = vol.Schema(
    {
        vol.Required("source"): cv.string,
        vol.Required("new_name"): cv.string,
        vol.Optional("encoding", default="json"): vol.In(ENCODINGS),
    }
)


@dataclass
class _Target:
    handler: Any
    home: Any
    schedule: Any | None = None


def _therm_schedules(home: Any) -> list[Any]:
    return [
        s
        for s in getattr(home, "schedules", {}).values()
        if "therm" in str(getattr(s, "type", "")).lower()
    ]


def _homes(hass: HomeAssistant) -> list[_Target]:
    return [
        _Target(handler, home)
        for handler in get_netatmo_data_handlers(hass)
        for home in handler.account.homes.values()
        if _therm_schedules(home)
    ]


def _find_home(hass: HomeAssistant, home_id: str | None) -> _Target:
    homes = _homes(hass)
    if not homes:
        raise ServiceValidationError("Intégration Netatmo non chargée ou aucun logement chauffé.")
    if home_id:
        for target in homes:
            if target.home.entity_id == home_id or normalize(getattr(target.home, "name", "")) == normalize(home_id):
                return target
        raise ServiceValidationError(f"Logement « {home_id} » introuvable.")
    if len(homes) > 1:
        names = ", ".join(f"{getattr(t.home, 'name', '?')} ({t.home.entity_id})" for t in homes)
        raise ServiceValidationError(f"Plusieurs logements Netatmo : préciser « home_id » ({names}).")
    return homes[0]


def _find_schedule(hass: HomeAssistant, key: str) -> _Target:
    matches = [
        _Target(t.handler, t.home, s)
        for t in _homes(hass)
        for s in _therm_schedules(t.home)
        if s.entity_id == key
    ]
    if not matches:
        matches = [
            _Target(t.handler, t.home, s)
            for t in _homes(hass)
            for s in _therm_schedules(t.home)
            if normalize(s.name) == normalize(key)
        ]
    if len(matches) == 1:
        return matches[0]
    if not matches:
        raise ServiceValidationError(f"Planning « {key} » introuvable (nom ou identifiant).")
    raise ServiceValidationError(f"Plusieurs plannings nommés « {key} » : utiliser son identifiant.")


def _heated_rooms(home: Any) -> dict[str, str]:
    """Pièces chauffées {id: nom} : celles présentes dans les plannings existants."""
    names = {str(rid): getattr(room, "name", str(rid)) for rid, room in getattr(home, "rooms", {}).items()}
    ids: list[str] = []
    for schedule in _therm_schedules(home):
        for zone in schedule.zones:
            for room in getattr(zone, "rooms", []):
                rid = str(room.entity_id)
                if rid not in ids:
                    ids.append(rid)
    if not ids:
        ids = list(names)
    return {rid: names.get(rid, rid) for rid in ids}


def _check_name(home: Any, name: str, exclude_id: str | None = None) -> str:
    name = name.strip()
    if not name:
        raise ServiceValidationError("Le nom du planning ne peut pas être vide.")
    for schedule in _therm_schedules(home):
        if schedule.entity_id != exclude_id and normalize(schedule.name) == normalize(name):
            raise ServiceValidationError(f"Un planning « {schedule.name} » existe déjà.")
    return name


async def _post(home: Any, endpoint: str, fields: dict[str, Any], encoding: str) -> dict[str, Any]:
    """Appel API ; renvoie {"http_status", "body"} (réponse brute de Netatmo)."""
    params = build_request_params(encoding, fields)
    _LOGGER.debug("POST %s (encodage %s) : %s", endpoint, encoding, params)
    try:
        resp = await home.auth.async_post_api_request(endpoint=endpoint, params=params)
        status = getattr(resp, "status", None)
        try:
            data: Any = await resp.json(content_type=None)
        except Exception:  # noqa: BLE001 - corps non JSON
            data = await resp.text()
    except Exception as err:  # noqa: BLE001 - pyatmo lève ApiError & co.
        raise HomeAssistantError(f"Échec de l'appel Netatmo {endpoint} : {err}") from err
    _LOGGER.debug("Réponse %s : HTTP %s %s", endpoint, status, data)
    api_response = {"http_status": status, "body": data}
    if (error := api_error(data)) is not None:
        _LOGGER.error("Netatmo a refusé %s (HTTP %s) : %s — réponse : %s", endpoint, status, error, data)
        raise HomeAssistantError(f"Netatmo a refusé la requête {endpoint} : {error}. Réponse : {data}")
    return api_response


async def _refresh(hass: HomeAssistant, handler: Any) -> None:
    """Relit les plannings : topologie Netatmo (homesdata) puis notre coordinator.

    handler.async_force_update("account") ne fait que remettre la lecture de
    homesdata en tête de file (traitée au prochain tick du data handler) : on lit
    donc la topologie directement, puis on le notifie pour les entités Netatmo.
    """
    try:
        await handler.account.async_update_topology()
    except Exception as err:  # noqa: BLE001
        _LOGGER.warning("Relecture de la topologie Netatmo impossible : %s", err)
    try:
        handler.async_force_update("account")
    except (KeyError, ValueError, AttributeError) as err:
        _LOGGER.debug("async_force_update impossible : %s", err)
    for entry in hass.config_entries.async_entries(DOMAIN):
        if entry.state is ConfigEntryState.LOADED:
            await entry.runtime_data.async_refresh()


def _validate(zones, timetable, away_temp, hg_temp) -> None:
    try:
        validate_schedule(zones, timetable, away_temp, hg_temp)
    except ScheduleValidationError as err:
        raise ServiceValidationError(str(err)) from err


async def _create(
    hass: HomeAssistant, target: _Target, name: str, zones, timetable, away_temp, hg_temp, encoding: str
) -> ServiceResponse:
    home = target.home
    _validate(zones, timetable, away_temp, hg_temp)
    fields = {
        "home_id": home.entity_id,
        "name": name,
        "zones": zones,
        "timetable": timetable,
        "hg_temp": hg_temp,
        "away_temp": away_temp,
    }
    api_response = await _post(home, API_CREATE_SCHEDULE, fields, encoding)
    await _refresh(hass, target.handler)
    body = api_response["body"].get("body")
    schedule_id = body.get("schedule_id") if isinstance(body, dict) else None
    if not schedule_id:
        # Id non renvoyé : on le retrouve par son nom dans la topologie relue
        fresh = target.handler.account.homes.get(home.entity_id, home)
        found = [s for s in _therm_schedules(fresh) if normalize(s.name) == normalize(name)]
        if found:
            schedule_id = found[0].entity_id
        else:
            _LOGGER.warning(
                "Planning « %s » absent après création (réponse Netatmo : %s)", name, api_response
            )
    return {
        "schedule_id": schedule_id,
        "name": name,
        "home_id": home.entity_id,
        "found": schedule_id is not None,
        "encoding": encoding,
        "api_response": api_response,
    }


def async_register_services(hass: HomeAssistant) -> None:
    """Enregistre les actions d'écriture."""

    async def create_schedule(call: ServiceCall) -> ServiceResponse:
        target = _find_home(hass, call.data.get("home_id"))
        home = target.home
        name = _check_name(home, call.data["name"])
        try:
            zones = build_new_zones(call.data["zones"], _heated_rooms(home))
            programs = parse_days(call.data["days"], ZoneLookup(zones))
            timetable = build_timetable(programs)
            away = check_temperature(call.data["away_temp"], "away_temp")
            hg = check_temperature(call.data["hg_temp"], "hg_temp")
        except ScheduleValidationError as err:
            raise ServiceValidationError(str(err)) from err
        return await _create(hass, target, name, zones, timetable, away, hg, call.data["encoding"])

    async def update_schedule(call: ServiceCall) -> ServiceResponse:
        target = _find_schedule(hass, call.data["schedule"])
        home, schedule = target.home, target.schedule
        name = schedule.name
        if call.data.get("new_name"):
            name = _check_name(home, call.data["new_name"], exclude_id=schedule.entity_id)
        zones, timetable = schedule_to_api(schedule)
        away = call.data.get("away_temp", schedule.away_temp)
        hg = call.data.get("hg_temp", schedule.hg_temp)
        try:
            if call.data.get("zones"):
                zones = apply_zone_changes(zones, call.data["zones"], _heated_rooms(home))
            if call.data.get("days"):
                programs = parse_days(call.data["days"], ZoneLookup(zones))
                timetable = build_timetable(programs, base=timetable)
        except ScheduleValidationError as err:
            raise ServiceValidationError(str(err)) from err
        _validate(zones, timetable, away, hg)
        fields = {
            "home_id": home.entity_id,
            "schedule_id": schedule.entity_id,
            # Le vrai nom (pyatmo envoie « Default », ce qui renommerait le planning)
            "name": name,
            "zones": zones,
            "timetable": timetable,
            "hg_temp": hg,
            "away_temp": away,
        }
        encoding = call.data["encoding"]
        api_response = await _post(home, API_SYNC_SCHEDULE, fields, encoding)
        await _refresh(hass, target.handler)
        return {
            "schedule_id": schedule.entity_id,
            "name": name,
            "home_id": home.entity_id,
            "encoding": encoding,
            "api_response": api_response,
        }

    async def copy_schedule(call: ServiceCall) -> ServiceResponse:
        target = _find_schedule(hass, call.data["source"])
        home, schedule = target.home, target.schedule
        name = _check_name(home, call.data["new_name"])
        zones, timetable = schedule_to_api(schedule)
        return await _create(
            hass, target, name, zones, timetable, schedule.away_temp, schedule.hg_temp,
            call.data["encoding"],
        )

    for service, handler, schema in (
        (SERVICE_CREATE_SCHEDULE, create_schedule, CREATE_SCHEMA),
        (SERVICE_UPDATE_SCHEDULE, update_schedule, UPDATE_SCHEMA),
        (SERVICE_COPY_SCHEDULE, copy_schedule, COPY_SCHEMA),
    ):
        hass.services.async_register(
            DOMAIN, service, handler, schema=schema, supports_response=SupportsResponse.OPTIONAL
        )
