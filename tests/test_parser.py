"""Tests du décodage des plannings (sans Home Assistant)."""
import importlib.util
import pathlib
import sys
import types

BASE = pathlib.Path(__file__).parents[1] / "custom_components" / "netatmo_schedules"
pkg = types.ModuleType("nsched")
pkg.__path__ = [str(BASE)]
sys.modules["nsched"] = pkg
from nsched.parser import build_segments, find_current, split_by_day, zone_info  # noqa: E402

ZONES = {
    0: zone_info({"id": 0, "name": "Comfort", "type": 0, "rooms": [{"id": "r1", "therm_setpoint_temperature": 19.5}]}, {"r1": "Salon"}),
    1: zone_info({"id": 1, "name": "Night", "type": 1, "rooms": [{"id": "r1", "therm_setpoint_temperature": 16}]}, {"r1": "Salon"}),
}
TT = [{"zone_id": 1, "m_offset": 0}, {"zone_id": 0, "m_offset": 390}, {"zone_id": 1, "m_offset": 1350}]


def test_zone_names_fr():
    assert ZONES[0]["name"] == "Confort" and ZONES[1]["name"] == "Nuit"


def test_days():
    days = split_by_day(build_segments(TT, ZONES))
    assert [(s["start"], s["end"], s["zone"]) for s in days["lundi"]] == [
        ("00:00", "06:30", "Nuit"), ("06:30", "22:30", "Confort"), ("22:30", "24:00", "Nuit")]
    assert days["mardi"] == [{"start": "00:00", "end": "24:00", "zone": "Nuit", "zone_type": "night", "temperature": 16}]


def test_current_and_wrap():
    segs = build_segments(TT, ZONES)
    cur, nxt = find_current(segs, 7 * 1440 - 1)
    assert cur["zone"] == "Nuit" and nxt["zone"] == "Confort" and nxt["start"] == 390


def test_day_without_midnight_entry_inherits_previous_zone():
    # Format Netatmo réel : pas d'entrée à 00:00 le mardi, la Nuit de lundi continue
    tt = [{"zone_id": 1, "m_offset": 0}, {"zone_id": 0, "m_offset": 420}, {"zone_id": 1, "m_offset": 1320},
          {"zone_id": 0, "m_offset": 1440 + 420}, {"zone_id": 1, "m_offset": 1440 + 1320}]
    days = split_by_day(build_segments(tt, ZONES))
    assert [(s["start"], s["end"], s["zone"]) for s in days["mardi"]] == [
        ("00:00", "07:00", "Nuit"), ("07:00", "22:00", "Confort"), ("22:00", "24:00", "Nuit")]
    assert [(s["start"], s["end"], s["zone"]) for s in days["mercredi"]] == [("00:00", "24:00", "Nuit")]
