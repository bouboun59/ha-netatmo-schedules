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
from homeassistant.helpers.event import async_call_later

from .const import (
    API_CREATE_SCHEDULE,
    API_SYNC_SCHEDULE,
    DOMAIN,
    REFRESH_DELAY,
    SERVICE_COPY_SCHEDULE,
    SERVICE_CREATE_SCHEDULE,
    SERVICE_UPDATE_SCHEDULE,
)
from .coordinator import get_netatmo_data_handlers
from .schedule_builder import (
    ScheduleValidationError,
    ZoneLookup,
    apply_zone_changes,
    build_new_zones,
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
    }
)
COPY_SCHEMA = vol.Schema(
    {
        vol.Required("source"): cv.string,
        vol.Required("new_name"): cv.string,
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


async def _post(home: Any, endpoint: str, query: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    """Appel API au format pyatmo : paramètres d'URL + corps JSON."""
    _LOGGER.debug("POST %s params=%s json=%s", endpoint, query, body)
    try:
        resp = await home.auth.async_post_api_request(
            endpoint=endpoint, params={"params": query, "json": body}
        )
        data = await resp.json()
    except Exception as err:  # noqa: BLE001 - pyatmo lève ApiError & co.
        raise HomeAssistantError(f"Échec de l'appel Netatmo {endpoint} : {err}") from err
    if not isinstance(data, dict) or data.get("status") != "ok":
        raise HomeAssistantError(f"Netatmo a refusé la requête {endpoint} : {data}")
    return data


async def _refresh(hass: HomeAssistant) -> None:
    """Relit les plannings : Netatmo (homesdata) puis notre coordinator."""
    for handler in get_netatmo_data_handlers(hass):
        try:
            handler.async_force_update("account")
        except (KeyError, ValueError, AttributeError) as err:
            _LOGGER.warning("Rafraîchissement Netatmo impossible : %s", err)

    async def _later(_now: Any) -> None:
        for entry in hass.config_entries.async_entries(DOMAIN):
            if entry.state is ConfigEntryState.LOADED:
                await entry.runtime_data.async_request_refresh()

    # Le data handler Netatmo traite la file de mise à jour toutes les ~10 s
    async_call_later(hass, REFRESH_DELAY, _later)


def _validate(zones, timetable, away_temp, hg_temp) -> None:
    try:
        validate_schedule(zones, timetable, away_temp, hg_temp)
    except ScheduleValidationError as err:
        raise ServiceValidationError(str(err)) from err


async def _create(hass: HomeAssistant, home: Any, name: str, zones, timetable, away_temp, hg_temp) -> ServiceResponse:
    _validate(zones, timetable, away_temp, hg_temp)
    data = await _post(
        home,
        API_CREATE_SCHEDULE,
        {"home_id": home.entity_id, "name": name},
        {"zones": zones, "timetable": timetable, "away_temp": away_temp, "hg_temp": hg_temp},
    )
    await _refresh(hass)
    body = data.get("body") or {}
    return {"schedule_id": body.get("schedule_id"), "name": name, "home_id": home.entity_id}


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
        return await _create(hass, home, name, zones, timetable, away, hg)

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
        await _post(
            home,
            API_SYNC_SCHEDULE,
            # Le vrai nom (pyatmo envoie « Default », ce qui renommerait le planning)
            {"home_id": home.entity_id, "schedule_id": schedule.entity_id, "name": name},
            {"zones": zones, "timetable": timetable, "away_temp": away, "hg_temp": hg},
        )
        await _refresh(hass)
        return {"schedule_id": schedule.entity_id, "name": name, "home_id": home.entity_id}

    async def copy_schedule(call: ServiceCall) -> ServiceResponse:
        target = _find_schedule(hass, call.data["source"])
        home, schedule = target.home, target.schedule
        name = _check_name(home, call.data["new_name"])
        zones, timetable = schedule_to_api(schedule)
        return await _create(hass, home, name, zones, timetable, schedule.away_temp, schedule.hg_temp)

    for service, handler, schema in (
        (SERVICE_CREATE_SCHEDULE, create_schedule, CREATE_SCHEMA),
        (SERVICE_UPDATE_SCHEDULE, update_schedule, UPDATE_SCHEMA),
        (SERVICE_COPY_SCHEDULE, copy_schedule, COPY_SCHEMA),
    ):
        hass.services.async_register(
            DOMAIN, service, handler, schema=schema, supports_response=SupportsResponse.OPTIONAL
        )
