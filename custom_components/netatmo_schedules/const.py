"""Constantes de Netatmo Schedules."""

from __future__ import annotations

DOMAIN = "netatmo_schedules"
VERSION = "0.3.0"
NETATMO_DOMAIN = "netatmo"
NETATMO_DATA_HANDLER = "netatmo_data_handler"
NETATMO_ACCOUNT_PUBLISHER = "account"

CARD_URL = "/netatmo_schedules/netatmo-schedule-card.js"
CARD_FILENAME = "netatmo-schedule-card.js"

SERVICE_REFRESH = "refresh"
SERVICE_CREATE_SCHEDULE = "create_schedule"
SERVICE_UPDATE_SCHEDULE = "update_schedule"
SERVICE_COPY_SCHEDULE = "copy_schedule"

API_CREATE_SCHEDULE = "api/createnewhomeschedule"
API_SYNC_SCHEDULE = "api/synchomeschedule"

# Délai avant de relire nos plannings après une écriture (le data handler Netatmo
# traite sa file de mise à jour toutes les ~10 s)
REFRESH_DELAY = 15

MINUTES_PER_DAY = 1440
MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY

DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]

# Types de zones Netatmo (API homesdata) -> (clé, libellé par défaut)
ZONE_TYPES: dict[int, tuple[str, str]] = {
    0: ("comfort", "Confort"),
    1: ("night", "Nuit"),
    2: ("away", "Absent"),
    3: ("frost_guard", "Hors-gel"),
    4: ("custom", "Personnalisé"),
    5: ("eco", "Éco"),
    8: ("comfort_plus", "Confort +"),
}
