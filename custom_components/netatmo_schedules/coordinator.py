"""Lecture des plannings depuis l'intégration Netatmo déjà configurée."""

from __future__ import annotations

from datetime import timedelta
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .const import (
    DOMAIN,
    MINUTES_PER_DAY,
    NETATMO_ACCOUNT_PUBLISHER,
    NETATMO_DATA_HANDLER,
    NETATMO_DOMAIN,
)
from .parser import build_segments, find_current, split_by_day, week_minute_to_label, zone_info

_LOGGER = logging.getLogger(__name__)

UPDATE_INTERVAL = timedelta(minutes=1)


def get_netatmo_data_handlers(hass: HomeAssistant) -> list[Any]:
    """Retourne les data handlers des entrées Netatmo chargées."""
    handlers = []
    for entry in hass.config_entries.async_entries(NETATMO_DOMAIN):
        if entry.state is not ConfigEntryState.LOADED:
            continue
        handler = None
        runtime = getattr(entry, "runtime_data", None)
        if runtime is not None:
            # HA ≥ 2026.x : runtime_data est directement le NetatmoDataHandler
            if getattr(runtime, "account", None) is not None:
                handler = runtime
            else:
                handler = getattr(runtime, "data_handler", None)
            if handler is None and isinstance(runtime, dict):
                handler = runtime.get(NETATMO_DATA_HANDLER)
        if handler is None:
            entry_data = hass.data.get(NETATMO_DOMAIN, {}).get(entry.entry_id)
            if isinstance(entry_data, dict):
                handler = entry_data.get(NETATMO_DATA_HANDLER)
        if handler is not None and getattr(handler, "account", None) is not None:
            handlers.append(handler)
    return handlers


def _active_schedule_ids(hass: HomeAssistant) -> set[str]:
    """Planning actif selon les entités climate Netatmo (à jour via webhook)."""
    ids = set()
    for state in hass.states.async_all("climate"):
        sid = state.attributes.get("selected_schedule_id")
        if sid:
            ids.add(str(sid))
    return ids


class NetatmoSchedulesCoordinator(DataUpdateCoordinator[dict[str, dict[str, Any]]]):
    """Calcule toutes les minutes l'état des plannings (aucun appel API)."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=UPDATE_INTERVAL,
        )

    async def _async_update_data(self) -> dict[str, dict[str, Any]]:
        handlers = get_netatmo_data_handlers(self.hass)
        if not handlers:
            raise UpdateFailed("Intégration Netatmo non chargée")

        active_ids = _active_schedule_ids(self.hass)
        now = dt_util.now()
        week_minute = now.weekday() * MINUTES_PER_DAY + now.hour * 60 + now.minute

        result: dict[str, dict[str, Any]] = {}
        for handler in handlers:
            for home in handler.account.homes.values():
                room_names = {
                    str(rid): getattr(room, "name", str(rid))
                    for rid, room in getattr(home, "rooms", {}).items()
                }
                for schedule in getattr(home, "schedules", {}).values():
                    if str(getattr(schedule, "type", "")).lower().find("therm") == -1:
                        continue
                    result[schedule.entity_id] = self._build(
                        home, schedule, room_names, active_ids, week_minute
                    )
        return result

    @staticmethod
    def _build(home, schedule, room_names, active_ids, week_minute) -> dict[str, Any]:
        zones_raw = [
            {
                "id": z.entity_id,
                "name": z.name,
                "type": z.type,
                "rooms": [
                    {
                        "id": r.entity_id,
                        "therm_setpoint_temperature": getattr(r, "therm_setpoint_temperature", None),
                    }
                    for r in getattr(z, "rooms", [])
                ],
            }
            for z in schedule.zones
        ]
        zones = {z["id"]: zone_info(z, room_names) for z in zones_raw}
        timetable = [{"m_offset": t.m_offset, "zone_id": t.zone_id} for t in schedule.timetable]
        segments = build_segments(timetable, zones)
        current, nxt = find_current(segments, week_minute)

        if active_ids:
            active = schedule.entity_id in active_ids
        else:
            active = bool(getattr(schedule, "selected", False))

        return {
            "id": schedule.entity_id,
            "name": schedule.name,
            "home_id": home.entity_id,
            "home_name": getattr(home, "name", "Netatmo"),
            "active": active,
            "away_temp": getattr(schedule, "away_temp", None),
            "hg_temp": getattr(schedule, "hg_temp", None),
            "zones": list(zones.values()),
            "days": split_by_day(segments),
            "current": current,
            "next": nxt,
            "next_label": week_minute_to_label(nxt["start"]) if nxt else None,
        }

    async def async_force_netatmo_refresh(self) -> None:
        """Demande à l'intégration Netatmo de relire la topologie (homesdata)."""
        for handler in get_netatmo_data_handlers(self.hass):
            try:
                handler.async_force_update(NETATMO_ACCOUNT_PUBLISHER)
            except (KeyError, ValueError, AttributeError) as err:
                _LOGGER.warning("Rafraîchissement Netatmo impossible : %s", err)
