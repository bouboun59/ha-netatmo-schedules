"""Tests de la construction / validation des plannings à écrire (sans Home Assistant)."""
import importlib
import pathlib
import sys
import types

import pytest

BASE = pathlib.Path(__file__).parents[1] / "custom_components" / "netatmo_schedules"
if "nsched" not in sys.modules:
    pkg = types.ModuleType("nsched")
    pkg.__path__ = [str(BASE)]
    sys.modules["nsched"] = pkg
sb = importlib.import_module("nsched.schedule_builder")
ScheduleValidationError = sb.ScheduleValidationError

ROOMS = {"r1": "Salon", "r2": "Chambre"}
SPECS = [
    {"name": "Confort+", "type": "confort+", "temperature": 21},
    {"name": "Confort", "type": "confort", "temperature": 19.5},
    {"name": "Nuit", "type": "nuit", "temperature": 16, "rooms": {"chambre": 15}},
    {"name": "Éco", "type": "eco", "temperature": 17},
]
WEEK = {
    "lundi-vendredi": "00:00 Nuit, 06:00 Confort+, 08:00 Éco, 17:30 confort, 22:30 Nuit",
    "samedi": "00:00 Nuit, 08:00 Confort",
    "Sunday": ["00:00 Confort", "23:00 nuit"],
}


def _zones():
    return sb.build_new_zones(SPECS, ROOMS)


def _week():
    zones = _zones()
    return zones, sb.build_timetable(sb.parse_days(WEEK, sb.ZoneLookup(zones)))


# ---------------------------------------------------------------- zones

def test_build_new_zones():
    zones = _zones()
    assert [(z["id"], z["name"], z["type"]) for z in zones] == [
        (0, "Confort+", 8), (1, "Confort", 0), (2, "Nuit", 1), (3, "Éco", 5)]
    assert zones[2]["rooms"] == [
        {"id": "r1", "therm_setpoint_temperature": 16.0},
        {"id": "r2", "therm_setpoint_temperature": 15.0}]


def test_zone_lookup_insensitive():
    lookup = sb.ZoneLookup(_zones())
    assert lookup.resolve("eco") == 3
    assert lookup.resolve("ÉCO") == 3
    assert lookup.resolve("confort +") == 0
    assert lookup.resolve("CONFORT") == 1
    assert lookup.resolve("2") == 2


def test_zone_lookup_api_default_names():
    # Noms renvoyés en anglais par l'API, affichés en français par la carte
    zones = [{"id": 0, "name": "Comfort", "type": 0, "rooms": []},
             {"id": 1, "name": "Night", "type": 1, "rooms": []}]
    lookup = sb.ZoneLookup(zones)
    assert lookup.resolve("Confort") == 0 and lookup.resolve("comfort") == 0
    assert lookup.resolve("nuit") == 1 and lookup.resolve("Night") == 1


def test_zone_lookup_unknown():
    with pytest.raises(ScheduleValidationError, match="introuvable"):
        sb.ZoneLookup(_zones()).resolve("Sieste")


def test_zone_temperature_out_of_range():
    with pytest.raises(ScheduleValidationError, match="hors limites"):
        sb.build_new_zones([{"name": "Confort", "type": 0, "temperature": 31}], ROOMS)
    with pytest.raises(ScheduleValidationError, match="hors limites"):
        sb.build_new_zones([{"name": "Nuit", "type": 1, "temperature": 6.5}], ROOMS)


def test_zone_missing_temperature():
    with pytest.raises(ScheduleValidationError, match="consigne manquante"):
        sb.build_new_zones([{"name": "Confort", "rooms": {"Salon": 20}}], ROOMS)


def test_zone_type_from_name_and_unknown():
    assert sb.build_new_zones([{"name": "Nuit", "temperature": 16}], ROOMS)[0]["type"] == 1
    with pytest.raises(ScheduleValidationError, match="Type de zone"):
        sb.build_new_zones([{"name": "Sieste", "temperature": 16}], ROOMS)


# ---------------------------------------------------------------- jours

def test_day_keys():
    assert sb.parse_day_key("lundi") == [0]
    assert sb.parse_day_key("Dimanche") == [6]
    assert sb.parse_day_key("tuesday") == [1]
    assert sb.parse_day_key("lundi-vendredi") == [0, 1, 2, 3, 4]
    assert sb.parse_day_key("samedi au dimanche") == [5, 6]
    assert sb.parse_day_key("tous") == list(range(7))
    with pytest.raises(ScheduleValidationError, match="inconnu"):
        sb.parse_day_key("lundy")


def test_parse_day_program():
    lookup = sb.ZoneLookup(_zones())
    assert sb.parse_day_program("00:00 Nuit, 06:00 Confort+, 8h00 Éco, 22:30 Nuit", lookup, "Lundi") == [
        (0, 2), (360, 0), (480, 3), (1350, 2)]


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("06:00 Confort, 22:00 Nuit", "commencer à 00:00"),
        ("00:00 Nuit, 08:00 Confort, 07:00 Éco", "croissants"),
        ("00:00 Nuit, 08:00 Confort, 08:00 Éco", "croissants"),
        ("00:00 Nuit, 24:00 Confort", "invalide"),
        ("00:00 Nuit, 07:61 Confort", "invalide"),
        ("00:00 Nuit, Confort", "format"),
        ("00:00 Nuit, 07:00 Sieste", "introuvable"),
        ("", "aucun créneau"),
    ],
)
def test_parse_day_program_errors(text, message):
    with pytest.raises(ScheduleValidationError, match=message):
        sb.parse_day_program(text, sb.ZoneLookup(_zones()), "Lundi")


def test_build_timetable_full_week():
    zones, timetable = _week()
    offsets = [e["m_offset"] for e in timetable]
    assert offsets == sorted(offsets) and offsets[0] == 0
    assert timetable[:5] == [
        {"m_offset": 0, "zone_id": 2}, {"m_offset": 360, "zone_id": 0},
        {"m_offset": 480, "zone_id": 3}, {"m_offset": 1050, "zone_id": 1},
        {"m_offset": 1350, "zone_id": 2}]
    assert {"m_offset": 4 * 1440 + 1350, "zone_id": 2} in timetable
    # Samedi finit en Confort et dimanche commence en Confort : pas d'entrée dimanche 00:00
    assert timetable[-2:] == [{"m_offset": 5 * 1440 + 480, "zone_id": 1}, {"m_offset": 6 * 1440 + 1380, "zone_id": 2}]
    sb.validate_schedule(zones, timetable, 12, 7)


def test_build_timetable_missing_day():
    zones = _zones()
    programs = sb.parse_days({"lundi-samedi": "00:00 Nuit"}, sb.ZoneLookup(zones))
    with pytest.raises(ScheduleValidationError, match="dimanche"):
        sb.build_timetable(programs)


def test_days_defined_twice():
    with pytest.raises(ScheduleValidationError, match="plusieurs fois"):
        sb.parse_days({"lundi-mardi": "00:00 Nuit", "Monday": "00:00 Nuit"}, sb.ZoneLookup(_zones()))


def test_partial_update_keeps_other_days():
    # Planning existant sans entrée à 00:00 le mardi (la nuit de lundi continue)
    base = [{"m_offset": 0, "zone_id": 2}, {"m_offset": 420, "zone_id": 1},
            {"m_offset": 1320, "zone_id": 2}, {"m_offset": 1440 + 420, "zone_id": 1},
            {"m_offset": 1440 + 1320, "zone_id": 2}]
    programs = sb.parse_days({"lundi": "00:00 Nuit, 06:00 Confort, 22:30 Éco"}, sb.ZoneLookup(_zones()))
    timetable = sb.build_timetable(programs, base=base)
    assert timetable == [
        {"m_offset": 0, "zone_id": 2}, {"m_offset": 360, "zone_id": 1}, {"m_offset": 1350, "zone_id": 3},
        # Mardi 00:00 figé sur Nuit (zone qui y était active) au lieu d'hériter de « Éco »
        {"m_offset": 1440, "zone_id": 2},
        {"m_offset": 1440 + 420, "zone_id": 1}, {"m_offset": 1440 + 1320, "zone_id": 2}]


# ---------------------------------------------------------------- zones existantes

def test_apply_zone_changes():
    zones = _zones()
    new = sb.apply_zone_changes(
        zones,
        [{"zone": "confort", "temperature": 20}, {"zone": "Nuit", "rooms": {"Salon": 17}},
         {"zone": "Sieste", "type": "perso", "temperature": 18}],
        ROOMS,
    )
    assert zones[1]["rooms"][0]["therm_setpoint_temperature"] == 19.5  # original intact
    assert [r["therm_setpoint_temperature"] for r in new[1]["rooms"]] == [20, 20]
    assert [r["therm_setpoint_temperature"] for r in new[2]["rooms"]] == [17, 15]
    assert new[-1]["id"] == 4 and new[-1]["type"] == 4 and new[-1]["name"] == "Sieste"
    with pytest.raises(ScheduleValidationError, match="introuvable"):
        sb.apply_zone_changes(zones, [{"zone": "Sieste", "temperature": 18}], ROOMS)
    with pytest.raises(ScheduleValidationError, match="hors limites"):
        sb.apply_zone_changes(zones, [{"zone": "Confort", "temperature": 35}], ROOMS)


# ---------------------------------------------------------------- validation finale

def test_validate_errors():
    zones, timetable = _week()

    def err(z=zones, t=timetable, away=12, hg=7):
        with pytest.raises(ScheduleValidationError) as exc:
            sb.validate_schedule(z, t, away, hg)
        return str(exc.value)

    assert "m_offset 0" in err(t=timetable[1:])
    assert "strictement croissants" in err(t=[timetable[0], timetable[2], timetable[1]] + timetable[3:])
    assert "hors de la semaine" in err(t=timetable + [{"m_offset": 10080, "zone_id": 2}])
    assert "inexistantes" in err(t=timetable + [{"m_offset": 10000, "zone_id": 9}])
    assert "Nuit (type 1)" in err(z=[z for z in zones if z["type"] != 1])
    assert "Confort (jour, type 0)" in err(z=[z for z in zones if z["type"] != 0])
    assert "away_temp" in err(away=35)
    assert "hg_temp" in err(hg=5)
    bad = [dict(z) for z in zones]
    bad[0] = dict(bad[0], rooms=[{"id": "r1", "therm_setpoint_temperature": 32}])
    assert "hors limites" in err(z=bad)
    assert "Absent/Hors-gel" in err(z=zones + [{"id": 9, "name": "Absent", "type": 2, "rooms": [{"id": "r1", "therm_setpoint_temperature": 12}]}])
    assert "vide" in err(t=[])


# ---------------------------------------------------------------- encodage de la requête

FIELDS = {"home_id": "H1", "name": "Test Claude", "zones": [{"id": 0, "name": "Éco"}],
          "timetable": [{"m_offset": 0, "zone_id": 0}], "hg_temp": 7.0, "away_temp": 12}


def test_request_json():
    assert sb.build_request_params("json", FIELDS) == {"json": FIELDS}


def test_request_form():
    params = sb.build_request_params("form", FIELDS)
    assert "json" not in params and "params" not in params
    assert params["home_id"] == "H1" and params["hg_temp"] == "7.0" and params["away_temp"] == "12"
    assert params["zones"] == '[{"id":0,"name":"Éco"}]'
    assert params["timetable"] == '[{"m_offset":0,"zone_id":0}]'


def test_request_query_json():
    params = sb.build_request_params("query_json", dict(FIELDS, schedule_id="S1"))
    assert params["params"] == {"home_id": "H1", "name": "Test Claude", "schedule_id": "S1"}
    assert set(params["json"]) == {"zones", "timetable", "hg_temp", "away_temp"}


def test_request_unknown_encoding():
    with pytest.raises(ScheduleValidationError, match="Encodage"):
        sb.build_request_params("xml", FIELDS)


# ---------------------------------------------------------------- déduplication (code 21)

def _no_consecutive_duplicates(timetable):
    return all(a["zone_id"] != b["zone_id"] for a, b in zip(timetable, timetable[1:]))


def test_dedupe_day_junction():
    zones = _zones()
    timetable = sb.build_timetable(sb.parse_days({"tous": "00:00 Nuit, 07:00 Confort, 22:00 Nuit"}, sb.ZoneLookup(zones)))
    assert _no_consecutive_duplicates(timetable)
    # lundi 00:00 conservé, puis plus aucune entrée à minuit (Nuit continue)
    assert timetable[0] == {"m_offset": 0, "zone_id": 2}
    assert [e["m_offset"] for e in timetable if e["m_offset"] % 1440 == 0] == [0]
    assert len(timetable) == 1 + 7 * 2
    sb.validate_schedule(zones, timetable, 12, 7)


def test_dedupe_sunday_monday_keeps_first_entry():
    # Dimanche finit en Nuit et lundi 00:00 est Nuit : l'entrée m_offset 0 reste
    timetable = sb.dedupe_timetable([
        {"m_offset": 9960, "zone_id": 2}, {"m_offset": 0, "zone_id": 2},
        {"m_offset": 420, "zone_id": 1}, {"m_offset": 420 + 60, "zone_id": 1}])
    assert timetable == [{"m_offset": 0, "zone_id": 2}, {"m_offset": 420, "zone_id": 1},
                         {"m_offset": 9960, "zone_id": 2}]


def test_dedupe_partial_update():
    base = [{"m_offset": 0, "zone_id": 2}, {"m_offset": 420, "zone_id": 1},
            {"m_offset": 1320, "zone_id": 2}, {"m_offset": 1440 + 420, "zone_id": 1},
            {"m_offset": 1440 + 1320, "zone_id": 2}]
    lookup = sb.ZoneLookup(_zones())
    # Lundi finit en Nuit : le mardi 00:00 Nuit figé est redondant et n'est pas envoyé
    timetable = sb.build_timetable(sb.parse_days({"lundi": "00:00 Nuit, 06:00 Confort, 22:30 Nuit"}, lookup), base=base)
    assert timetable == [{"m_offset": 0, "zone_id": 2}, {"m_offset": 360, "zone_id": 1},
                         {"m_offset": 1350, "zone_id": 2}, {"m_offset": 1440 + 420, "zone_id": 1},
                         {"m_offset": 1440 + 1320, "zone_id": 2}]
    # Mardi remplacé en commençant par la zone de fin de lundi : 00:00 supprimé
    timetable = sb.build_timetable(sb.parse_days({"mardi": "00:00 Nuit, 08:00 Éco, 21:00 Nuit"}, lookup), base=base)
    assert _no_consecutive_duplicates(timetable)
    assert {"m_offset": 1440, "zone_id": 2} not in timetable
    assert {"m_offset": 1440 + 480, "zone_id": 3} in timetable


def test_validate_rejects_consecutive_duplicates():
    zones, timetable = _week()
    bad = sorted(timetable + [{"m_offset": 1440, "zone_id": 2}], key=lambda e: e["m_offset"])
    with pytest.raises(ScheduleValidationError, match="même zone"):
        sb.validate_schedule(zones, bad, 12, 7)


def test_schedule_to_api_dedupes():
    ns = types.SimpleNamespace
    sched = ns(zones=[], timetable=[ns(m_offset=0, zone_id=1), ns(m_offset=1440, zone_id=1), ns(m_offset=1500, zone_id=0)])
    assert sb.schedule_to_api(sched)[1] == [{"m_offset": 0, "zone_id": 1}, {"m_offset": 1500, "zone_id": 0}]


# ---------------------------------------------------------------- réponse API

def test_api_error_detection():
    real = {"body": {"error": {"message": "two same consecutive zone_id in timetable", "code": 21}},
            "status": "ok", "time_exec": 0.018}
    assert sb.api_error(real) == "two same consecutive zone_id in timetable (code 21)"
    assert sb.api_error({"error": {"message": "Invalid params", "code": 2}}) == "Invalid params (code 2)"
    assert "statut" in sb.api_error({"status": "failed"})
    assert sb.api_error("oops").startswith("réponse inattendue")
    assert sb.api_error({"status": "ok", "body": {"schedule_id": "abc"}}) is None
    assert sb.api_error({"status": "ok"}) is None


# ---------------------------------------------------------------- ajout de zone (v0.4.1)

def _existing():
    """Planning existant façon Netatmo : un seul Confort, une seule Nuit, ids 0, 1, 3."""
    zones = sb.build_new_zones(
        [{"name": "Confort", "type": "confort", "temperature": 19},
         {"name": "Nuit", "type": "nuit", "temperature": 16},
         {"name": "21", "type": "perso", "temperature": 21}],
        ROOMS,
    )
    zones[2]["id"] = 3
    timetable = sb.build_timetable(sb.parse_days({"tous": "00:00 Nuit, 07:00 Confort, 22:00 Nuit"},
                                                 sb.ZoneLookup(zones)))
    return zones, timetable


def test_new_zone_used_in_days_same_call():
    """Comme update_schedule : zones d'abord, puis jours résolus avec les zones à jour."""
    zones, timetable = _existing()
    zones = sb.apply_zone_changes(
        zones, [{"zone": "Confort++", "type": "perso", "temperature": 21.5}], ROOMS)
    new = zones[-1]
    assert (new["id"], new["name"], new["type"]) == (4, "Confort++", 4)
    assert [r["therm_setpoint_temperature"] for r in new["rooms"]] == [21.5, 21.5]
    programs = sb.parse_days({"mercredi": "00:00 Nuit, 06:00 Confort++, 08:00 Confort, 22:00 Nuit"},
                             sb.ZoneLookup(zones))
    timetable = sb.build_timetable(programs, base=timetable)
    sb.validate_schedule(zones, timetable, 12, 7)
    assert {"m_offset": 2 * 1440 + 360, "zone_id": 4} in timetable
    # Plusieurs zones ajoutées : ids consécutifs, dans l'ordre de la liste
    zones2 = sb.apply_zone_changes(
        _existing()[0],
        [{"zone": "A", "type": "eco", "temperature": 17}, {"zone": "B", "type": "perso", "temperature": 18}],
        ROOMS)
    assert [(z["id"], z["name"]) for z in zones2[-2:]] == [(4, "A"), (5, "B")]


def test_new_zone_does_not_hijack_existing_by_alias_or_id():
    zones, _ = _existing()
    # « Jour » = alias du type Confort, « 1 » = id de Nuit : ce sont bien des ajouts
    out = sb.apply_zone_changes(
        zones,
        [{"zone": "Jour", "type": "perso", "temperature": 20},
         {"zone": "1", "type": "perso", "temperature": 18}],
        ROOMS)
    assert [(z["id"], z["name"], z["type"]) for z in out] == [
        (0, "Confort", 0), (1, "Nuit", 1), (3, "21", 4), (4, "Jour", 4), (5, "1", 4)]
    assert out[0]["rooms"][0]["therm_setpoint_temperature"] == 19
    # Une zone portant déjà ce nom est modifiée, pas dupliquée
    out = sb.apply_zone_changes(zones, [{"zone": "21", "type": "perso", "temperature": 22}], ROOMS)
    assert len(out) == 3 and out[2]["rooms"][0]["therm_setpoint_temperature"] == 22
    # Modification sans type : alias de type toujours accepté
    out = sb.apply_zone_changes(zones, [{"zone": "jour", "temperature": 20}], ROOMS)
    assert out[0]["rooms"][0]["therm_setpoint_temperature"] == 20


def test_new_zone_name_rules():
    zones, _ = _existing()
    with pytest.raises(ScheduleValidationError, match="ni virgule"):
        sb.apply_zone_changes(zones, [{"zone": "Matin, tôt", "type": "perso", "temperature": 19}], ROOMS)
    with pytest.raises(ScheduleValidationError, match="hors limites"):
        sb.apply_zone_changes(zones, [{"zone": "Chaud", "type": "perso", "temperature": 31}], ROOMS)
    dup = zones + [dict(zones[2], id=7)]
    with pytest.raises(ScheduleValidationError, match="ambiguë"):
        sb.apply_zone_changes(dup, [{"zone": "21", "type": "perso", "temperature": 19}], ROOMS)
