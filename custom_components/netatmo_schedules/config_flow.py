"""Configuration en un clic (aucun paramètre)."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN, NETATMO_DOMAIN


class NetatmoSchedulesConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        if not self.hass.config_entries.async_entries(NETATMO_DOMAIN):
            return self.async_abort(reason="netatmo_missing")
        if user_input is not None:
            return self.async_create_entry(title="Plannings Netatmo", data={})
        return self.async_show_form(step_id="user")
