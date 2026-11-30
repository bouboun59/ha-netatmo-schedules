"""Un capteur par planning de chauffage Netatmo."""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN
from .coordinator import NetatmoSchedulesCoordinator


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: NetatmoSchedulesCoordinator = entry.runtime_data
    known: set[str] = set()

    @callback
    def _add_new() -> None:
        new = [sid for sid in (coordinator.data or {}) if sid not in known]
        if new:
            known.update(new)
            async_add_entities(NetatmoScheduleSensor(coordinator, sid) for sid in new)

    _add_new()
    entry.async_on_unload(coordinator.async_add_listener(_add_new))


class NetatmoScheduleSensor(CoordinatorEntity[NetatmoSchedulesCoordinator], SensorEntity):
    """État = zone en cours dans ce planning ; attributs = détail de la semaine."""

    _attr_has_entity_name = True
    _attr_icon = "mdi:calendar-clock"
    # Le détail de la semaine ne change pas : inutile de le stocker dans l'historique
    _unrecorded_attributes = frozenset({"days", "zones"})

    def __init__(self, coordinator: NetatmoSchedulesCoordinator, schedule_id: str) -> None:
        super().__init__(coordinator)
        self._sid = schedule_id
        data = coordinator.data[schedule_id]
        self._attr_unique_id = f"{DOMAIN}_{schedule_id}"
        self._attr_name = data["name"]
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, data["home_id"])},
            name="Plannings Netatmo",
            manufacturer="Netatmo",
            model="Plannings de chauffage",
        )

    @property
    def _data(self) -> dict[str, Any] | None:
        return (self.coordinator.data or {}).get(self._sid)

    @property
    def available(self) -> bool:
        return super().available and self._data is not None

    @property
    def native_value(self) -> str | None:
        data = self._data
        if not data or not data["current"]:
            return None
        return data["current"]["zone"]

    @property
    def icon(self) -> str:
        data = self._data
        return "mdi:calendar-check" if data and data["active"] else "mdi:calendar-clock"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        data = self._data
        if not data:
            return {}
        current = data["current"] or {}
        nxt = data["next"] or {}
        return {
            "netatmo_schedule": True,
            "schedule_id": data["id"],
            "schedule_name": data["name"],
            "active": data["active"],
            "current_temperature_setpoint": current.get("temperature"),
            "next_zone": nxt.get("zone"),
            "next_temperature_setpoint": nxt.get("temperature"),
            "next_change": data["next_label"],
            "away_temp": data["away_temp"],
            "hg_temp": data["hg_temp"],
            "zones": data["zones"],
            "days": data["days"],
        }
