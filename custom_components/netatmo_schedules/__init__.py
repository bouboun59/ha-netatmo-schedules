"""Netatmo Schedules : expose le contenu des plannings Netatmo dans Home Assistant."""

from __future__ import annotations

import asyncio
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import CARD_FILENAME, CARD_URL, DOMAIN, SERVICE_REFRESH, VERSION
from .coordinator import NetatmoSchedulesCoordinator
from .services import async_register_services

PLATFORMS = [Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type NetatmoSchedulesConfigEntry = ConfigEntry[NetatmoSchedulesCoordinator]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Sert la carte dashboard et l'ajoute automatiquement au frontend."""
    card_path = Path(__file__).parent / "www" / CARD_FILENAME
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(card_path), cache_headers=False)]
    )
    add_extra_js_url(hass, f"{CARD_URL}?v={VERSION}")

    async def _refresh(call: ServiceCall) -> None:
        for entry in hass.config_entries.async_entries(DOMAIN):
            if entry.state is not ConfigEntryState.LOADED:
                continue
            coordinator: NetatmoSchedulesCoordinator = entry.runtime_data
            await coordinator.async_force_netatmo_refresh()
            # Laisse le temps à l'intégration Netatmo de relire homesdata
            await asyncio.sleep(15)
            await coordinator.async_request_refresh()

    hass.services.async_register(DOMAIN, SERVICE_REFRESH, _refresh)
    async_register_services(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: NetatmoSchedulesConfigEntry) -> bool:
    coordinator = NetatmoSchedulesCoordinator(hass, entry)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: NetatmoSchedulesConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
