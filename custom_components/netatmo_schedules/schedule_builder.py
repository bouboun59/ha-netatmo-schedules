"""Construction et validation des plannings à écrire (indépendant de Home Assistant).

Format des zones (identique à l'API Netatmo homesdata / synchomeschedule) :
    {"id": 0, "name": "Comfort", "type": 0,
     "rooms": [{"id": "1234", "therm_setpoint_temperature": 19.5}]}
Format de la timetable : [{"m_offset": 0, "zone_id": 1}, ...] (minutes depuis lundi 00:00).
"""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any, Iterable

from .const import DAYS, MINUTES_PER_DAY, MINUTES_PER_WEEK, ZONE_TYPES
from .parser import DEFAULT_NAMES_FR

MIN_TEMP = 7.0
MAX_TEMP = 30.0

# Types de zone obligatoires dans un planning de chauffage (jour + nuit)
REQUIRED_ZONE_TYPES = {0: "Confort (jour, type 0)", 1: "Nuit (type 1)"}
# Absent / Hors-gel ne sont pas des zones : ils passent par away_temp / hg_temp
FORBIDDEN_ZONE_TYPES = {2, 3}

DAYS_EN = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
_ALL_DAYS_KEYS = {"tous", "touslesjours", "semaine", "all", "everyday", "week"}

# Alias de types de zone (normalisés)
ZONE_TYPE_ALIASES: dict[str, int] = {
    "0": 0, "confort": 0, "comfort": 0, "jour": 0, "day": 0,
    "1": 1, "nuit": 1, "night": 1,
    "4": 4, "perso": 4, "personnalise": 4, "custom": 4,
    "5": 5, "eco": 5,
    "8": 8, "confort+": 8, "comfort+": 8, "confortplus": 8, "comfortplus": 8,
    "comfort_plus": 8,
}

_TIME_ENTRY = re.compile(r"^\s*(\d{1,2})\s*[:hH]\s*(\d{2})?\s+(.+?)\s*$")


class ScheduleValidationError(ValueError):
    """Données de planning invalides (message en français, destiné à l'utilisateur)."""


def normalize(text: Any) -> str:
    """Minuscules, sans accents, sans espaces ni ponctuation (le « + » est conservé)."""
    text = unicodedata.normalize("NFKD", str(text))
    text = "".join(c for c in text if not unicodedata.combining(c)).casefold()
    return "".join(c for c in text if c.isalnum() or c == "+")


def check_temperature(value: Any, what: str) -> float:
    """Convertit et vérifie une consigne (7 à 30 °C)."""
    try:
        temp = float(value)
    except (TypeError, ValueError):
        raise ScheduleValidationError(f"{what} : consigne « {value} » invalide (nombre attendu).") from None
    if not MIN_TEMP <= temp <= MAX_TEMP:
        raise ScheduleValidationError(
            f"{what} : consigne {temp:g} °C hors limites ({MIN_TEMP:g} à {MAX_TEMP:g} °C)."
        )
    return temp


def parse_zone_type(value: Any) -> int:
    """'confort', 'Nuit', 'eco', 'confort+', 0, 1, 5, 8… -> type Netatmo."""
    key = normalize(value)
    if key in ZONE_TYPE_ALIASES:
        return ZONE_TYPE_ALIASES[key]
    raise ScheduleValidationError(
        f"Type de zone « {value} » inconnu (attendu : confort, nuit, eco, confort+, perso "
        "ou 0, 1, 5, 8, 4)."
    )


def zone_display_name(zone: dict[str, Any]) -> str:
    """Nom affiché (comme dans la carte / les capteurs)."""
    name = zone.get("name") or ZONE_TYPES.get(zone.get("type"), ("", f"Zone {zone.get('id')}"))[1]
    return DEFAULT_NAMES_FR.get(str(name).strip().lower(), str(name))


# ---------------------------------------------------------------- jours


def parse_day_key(key: Any) -> list[int]:
    """'lundi', 'Monday', 'lundi-vendredi', 'samedi-dimanche', 'tous' -> indices 0..6."""
    norm_key = normalize(key)
    if norm_key in _ALL_DAYS_KEYS:
        return list(range(7))
    parts = [p for p in re.split(r"\s*[-–]\s*|\s+(?:à|au|to)\s+", str(key).strip()) if p]
    if len(parts) == 2:
        start, end = _day_index(parts[0], key), _day_index(parts[1], key)
        if end < start:
            raise ScheduleValidationError(f"Plage de jours « {key} » invalide (début après fin).")
        return list(range(start, end + 1))
    return [_day_index(key, key)]


def _day_index(name: Any, original: Any) -> int:
    norm = normalize(name)
    for names in (DAYS, DAYS_EN):
        for idx, day in enumerate(names):
            if norm == normalize(day):
                return idx
    raise ScheduleValidationError(
        f"Jour « {original} » inconnu (attendu : lundi … dimanche, monday … sunday, "
        "une plage « lundi-vendredi » ou « tous »)."
    )


# ---------------------------------------------------------------- zones


class ZoneLookup:
    """Résout un nom de zone (insensible à la casse / aux accents / aux espaces) vers son id."""

    def __init__(self, zones: Iterable[dict[str, Any]]) -> None:
        self._by_key: dict[str, set[int]] = {}
        self._names: list[str] = []
        by_type: dict[int, list[int]] = {}
        for zone in zones:
            zid = zone["id"]
            display = zone_display_name(zone)
            self._names.append(display)
            for alias in {zone.get("name"), display, str(zid)}:
                if alias not in (None, ""):
                    self._by_key.setdefault(normalize(alias), set()).add(zid)
            by_type.setdefault(zone.get("type"), []).append(zid)
        # Le nom du type (« confort », « eco », « nuit »…) marche aussi s'il n'est pas ambigu
        for alias, ztype in ZONE_TYPE_ALIASES.items():
            if alias.isdigit():
                continue
            ids = by_type.get(ztype, [])
            if len(ids) == 1:
                self._by_key.setdefault(alias, {ids[0]})

    def resolve(self, name: Any) -> int:
        ids = self._by_key.get(normalize(name), set())
        if len(ids) == 1:
            return next(iter(ids))
        known = ", ".join(self._names) or "aucune"
        if not ids:
            raise ScheduleValidationError(f"Zone « {name} » introuvable (zones : {known}).")
        raise ScheduleValidationError(f"Zone « {name} » ambiguë (zones : {known}).")


def _room_temperatures(
    default_temp: Any,
    room_overrides: dict[str, Any] | None,
    rooms: dict[str, str],
    what: str,
    base: dict[str, float] | None = None,
) -> list[dict[str, Any]]:
    """Consignes par pièce : valeur commune + éventuelles exceptions {pièce: temp}."""
    temps: dict[str, float] = dict(base or {})
    if default_temp is not None:
        common = check_temperature(default_temp, what)
        temps = {rid: common for rid in rooms}
    for room_key, temp in (room_overrides or {}).items():
        rid = _resolve_room(room_key, rooms)
        temps[rid] = check_temperature(temp, f"{what}, pièce {rooms.get(rid, rid)}")
    missing = [rooms[rid] for rid in rooms if rid not in temps]
    if missing:
        raise ScheduleValidationError(
            f"{what} : consigne manquante pour {', '.join(missing)} "
            "(indiquer « temperature » ou une consigne par pièce)."
        )
    return [{"id": rid, "therm_setpoint_temperature": temps[rid]} for rid in rooms]


def _resolve_room(key: Any, rooms: dict[str, str]) -> str:
    if str(key) in rooms:
        return str(key)
    matches = [rid for rid, name in rooms.items() if normalize(name) == normalize(key)]
    if len(matches) == 1:
        return matches[0]
    raise ScheduleValidationError(
        f"Pièce « {key} » introuvable (pièces : {', '.join(rooms.values()) or 'aucune'})."
    )


def build_new_zones(specs: list[dict[str, Any]], rooms: dict[str, str]) -> list[dict[str, Any]]:
    """Zones d'un nouveau planning : [{name, type, temperature, rooms?}] -> format API."""
    if not specs:
        raise ScheduleValidationError("Au moins une zone est nécessaire.")
    if not rooms:
        raise ScheduleValidationError("Aucune pièce chauffée trouvée dans ce logement.")
    zones = []
    seen: set[str] = set()
    for idx, spec in enumerate(specs):
        name = str(spec.get("name") or "").strip()
        if not name:
            raise ScheduleValidationError(f"Zone n°{idx + 1} : nom manquant.")
        if re.search(r"[,;\n]", name):
            raise ScheduleValidationError(
                f"Zone « {name} » : le nom ne doit contenir ni virgule ni point-virgule."
            )
        if normalize(name) in seen:
            raise ScheduleValidationError(f"Zone « {name} » définie deux fois.")
        seen.add(normalize(name))
        ztype = parse_zone_type(spec.get("type", name))
        zones.append(
            {
                "id": idx,
                "name": name,
                "type": ztype,
                "rooms": _room_temperatures(
                    spec.get("temperature"), spec.get("rooms"), rooms, f"Zone « {name} »"
                ),
            }
        )
    return zones


def _zone_id_by_name(zones: list[dict[str, Any]], name: str) -> int:
    """Id de la zone dont le nom (brut ou affiché) correspond, sans alias de type ni id."""
    key = normalize(name)
    ids = {
        z["id"]
        for z in zones
        if key in {normalize(z.get("name") or ""), normalize(zone_display_name(z))}
    }
    if len(ids) > 1:
        raise _AmbiguousZone(f"Zone « {name} » ambiguë (plusieurs zones portent ce nom).")
    if ids:
        return next(iter(ids))
    raise ScheduleValidationError(f"Zone « {name} » introuvable.")


class _AmbiguousZone(ScheduleValidationError):
    """Nom porté par plusieurs zones : ni modification ni ajout."""


def apply_zone_changes(
    zones: list[dict[str, Any]], changes: list[dict[str, Any]], rooms: dict[str, str]
) -> list[dict[str, Any]]:
    """Modifie des zones existantes : [{zone, temperature?, rooms?, name?, type?}].

    Une zone inconnue accompagnée d'un « type » est ajoutée au planning.
    """
    zones = [dict(z, rooms=[dict(r) for r in z.get("rooms", [])]) for z in zones]
    for change in changes or []:
        key = change.get("zone", change.get("name"))
        if key in (None, ""):
            raise ScheduleValidationError("Chaque changement de zone doit indiquer « zone ».")
        try:
            if "type" in change and isinstance(key, str):
                # Ajout possible : seule une zone portant déjà ce nom est modifiée.
                # (Sinon « Jour », « eco » ou « 3 » désigneraient une zone existante
                # par son type ou son id, et la nouvelle zone l'écraserait.)
                zid = _zone_id_by_name(zones, key)
            else:
                zid = ZoneLookup(zones).resolve(key)
        except ScheduleValidationError as err:
            if "type" not in change or isinstance(err, _AmbiguousZone):
                raise
            # Nouvelle zone
            new = build_new_zones(
                [{"name": change.get("name", key), "type": change["type"],
                  "temperature": change.get("temperature"), "rooms": change.get("rooms")}],
                rooms,
            )[0]
            new["id"] = max((int(z["id"]) for z in zones), default=-1) + 1
            zones.append(new)
            continue
        zone = next(z for z in zones if z["id"] == zid)
        what = f"Zone « {zone_display_name(zone)} »"
        if change.get("temperature") is not None or change.get("rooms"):
            base = {
                str(r["id"]): r.get("therm_setpoint_temperature")
                for r in zone["rooms"]
                if r.get("therm_setpoint_temperature") is not None
            }
            room_set = rooms or {rid: rid for rid in base}
            zone["rooms"] = _room_temperatures(
                change.get("temperature"), change.get("rooms"), room_set, what, base
            )
        if change.get("name") and change.get("zone") is not None:
            zone["name"] = str(change["name"]).strip()
        if "type" in change:
            zone["type"] = parse_zone_type(change["type"])
    return zones


# ---------------------------------------------------------------- jours -> timetable


def parse_day_program(text: Any, lookup: ZoneLookup, day_label: str) -> list[tuple[int, int]]:
    """'06:00 Confort+, 08:00 Éco, 22:30 Nuit' -> [(minute du jour, zone_id), ...]."""
    if isinstance(text, (list, tuple)):
        items = [str(i) for i in text]
    else:
        items = re.split(r"[,;\n]", str(text or ""))
    items = [i.strip() for i in items if i.strip()]
    if not items:
        raise ScheduleValidationError(f"{day_label} : aucun créneau.")
    program: list[tuple[int, int]] = []
    for item in items:
        match = _TIME_ENTRY.match(item)
        if not match:
            raise ScheduleValidationError(
                f"{day_label} : « {item} » ne respecte pas le format « HH:MM Zone »."
            )
        hours, minutes = int(match.group(1)), int(match.group(2) or 0)
        if hours > 23 or minutes > 59:
            raise ScheduleValidationError(f"{day_label} : heure « {item} » invalide.")
        minute = hours * 60 + minutes
        if program and minute <= program[-1][0]:
            raise ScheduleValidationError(
                f"{day_label} : les horaires doivent être croissants (« {item} »)."
            )
        if not program and minute != 0:
            raise ScheduleValidationError(
                f"{day_label} : le premier créneau doit commencer à 00:00 (reçu « {item} »)."
            )
        try:
            zone_id = lookup.resolve(match.group(3))
        except ScheduleValidationError as err:
            raise ScheduleValidationError(f"{day_label} : {err}") from None
        program.append((minute, zone_id))
    return program


def parse_days(days: dict[Any, Any], lookup: ZoneLookup) -> dict[int, list[tuple[int, int]]]:
    """{'lundi': '00:00 Nuit, 06:00 Confort', 'samedi-dimanche': ...} -> {0: [...], ...}."""
    if not isinstance(days, dict) or not days:
        raise ScheduleValidationError("« days » doit être un dictionnaire jour -> créneaux.")
    result: dict[int, list[tuple[int, int]]] = {}
    for key, text in days.items():
        for idx in parse_day_key(key):
            if idx in result:
                raise ScheduleValidationError(f"Le jour {DAYS[idx]} est défini plusieurs fois.")
            result[idx] = parse_day_program(text, lookup, DAYS[idx].capitalize())
    return result


def build_timetable(
    programs: dict[int, list[tuple[int, int]]],
    base: list[dict[str, Any]] | None = None,
) -> list[dict[str, int]]:
    """Fusionne les jours fournis dans une timetable (base = planning existant, sinon vide)."""
    if base is None:
        missing = [DAYS[i] for i in range(7) if i not in programs]
        if missing:
            raise ScheduleValidationError(
                f"Jours manquants : {', '.join(missing)} (les 7 jours sont nécessaires)."
            )
    base_entries = sorted(
        ({"m_offset": int(e["m_offset"]), "zone_id": e["zone_id"]} for e in (base or [])),
        key=lambda e: e["m_offset"],
    )
    entries = [e for e in base_entries if e["m_offset"] // MINUTES_PER_DAY not in programs]
    # Un jour conservé qui suit un jour remplacé hérite de la zone de fin du jour
    # précédent : on fige explicitement sa zone à 00:00 pour ne pas la changer.
    for day in range(7):
        if day in programs or (day - 1) % 7 not in programs or not base_entries:
            continue
        start = day * MINUTES_PER_DAY
        if any(e["m_offset"] == start for e in entries):
            continue
        before = [e for e in base_entries if e["m_offset"] <= start]
        zone_id = (before[-1] if before else base_entries[-1])["zone_id"]
        entries.append({"m_offset": start, "zone_id": zone_id})
    for day, program in programs.items():
        entries.extend(
            {"m_offset": day * MINUTES_PER_DAY + minute, "zone_id": zone_id}
            for minute, zone_id in program
        )
    return dedupe_timetable(entries)


def dedupe_timetable(entries: Iterable[dict[str, Any]]) -> list[dict[str, int]]:
    """Trie et supprime les entrées dont la zone est identique à la précédente.

    Netatmo refuse « two same consecutive zone_id in timetable » (code 21) : les
    entrées 00:00 redondantes (même zone que la veille au soir) ne sont pas envoyées.
    La première entrée (lundi 00:00) est toujours conservée.
    """
    result: list[dict[str, int]] = []
    for entry in sorted(entries, key=lambda e: int(e["m_offset"])):
        entry = {"m_offset": int(entry["m_offset"]), "zone_id": entry["zone_id"]}
        if result and str(result[-1]["zone_id"]) == str(entry["zone_id"]):
            continue
        result.append(entry)
    return result


# ---------------------------------------------------------------- validation finale


def validate_schedule(
    zones: list[dict[str, Any]],
    timetable: list[dict[str, Any]],
    away_temp: Any,
    hg_temp: Any,
) -> None:
    """Vérifie le planning complet avant envoi ; lève ScheduleValidationError sinon."""
    errors: list[str] = []

    ids = [z.get("id") for z in zones]
    if len(set(ids)) != len(ids):
        errors.append("Identifiants de zones en double.")
    types = {z.get("type") for z in zones}
    for ztype, label in REQUIRED_ZONE_TYPES.items():
        if ztype not in types:
            errors.append(f"Il manque une zone {label}.")
    for zone in zones:
        label = f"Zone « {zone_display_name(zone)} »"
        if zone.get("type") in FORBIDDEN_ZONE_TYPES:
            errors.append(f"{label} : les types Absent/Hors-gel passent par away_temp/hg_temp.")
        if not zone.get("rooms"):
            errors.append(f"{label} : aucune pièce.")
        for room in zone.get("rooms", []):
            try:
                check_temperature(room.get("therm_setpoint_temperature"), f"{label}, pièce {room.get('id')}")
            except ScheduleValidationError as err:
                errors.append(str(err))

    for value, what in ((away_temp, "Température Absent (away_temp)"), (hg_temp, "Température Hors-gel (hg_temp)")):
        try:
            check_temperature(value, what)
        except ScheduleValidationError as err:
            errors.append(str(err))

    if not timetable:
        errors.append("Planning vide (aucun créneau).")
    else:
        offsets = [e.get("m_offset") for e in timetable]
        if any(not isinstance(o, int) or isinstance(o, bool) for o in offsets):
            errors.append("Décalages (m_offset) non entiers.")
        else:
            if offsets[0] != 0:
                errors.append("Le planning doit commencer le lundi à 00:00 (m_offset 0).")
            if any(b <= a for a, b in zip(offsets, offsets[1:])):
                errors.append("Les créneaux (m_offset) doivent être strictement croissants.")
        if any(str(a.get("zone_id")) == str(b.get("zone_id")) for a, b in zip(timetable, timetable[1:])):
            errors.append("Deux créneaux consécutifs ont la même zone (refusé par Netatmo).")
            if any(o < 0 or o >= MINUTES_PER_WEEK for o in offsets):
                errors.append(f"m_offset hors de la semaine (0 à {MINUTES_PER_WEEK - 1}).")
        unknown = sorted({str(e.get("zone_id")) for e in timetable} - {str(i) for i in ids})
        if unknown:
            errors.append(f"Zones inexistantes dans les créneaux : {', '.join(unknown)}.")

    if errors:
        raise ScheduleValidationError(" ".join(errors))


def schedule_to_api(schedule: Any) -> tuple[list[dict[str, Any]], list[dict[str, int]]]:
    """Objet pyatmo Schedule -> (zones, timetable) au format de l'API."""
    zones = [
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
    timetable = dedupe_timetable(
        {"m_offset": t.m_offset, "zone_id": t.zone_id} for t in schedule.timetable
    )
    return zones, timetable


# ---------------------------------------------------------------- requête API

ENCODINGS = ("json", "form", "query_json")
_QUERY_FIELDS = ("home_id", "schedule_id", "name")


def build_request_params(encoding: str, fields: dict[str, Any]) -> dict[str, Any]:
    """Argument « params » de pyatmo auth.async_post_api_request selon l'encodage.

    pyatmo (prepare_request_arguments) : la clé « params » part en query string,
    la clé « json » en corps JSON, et sinon tout le dict part en corps
    application/x-www-form-urlencoded.
    - json       : tout dans le corps JSON
    - form       : tout en form-urlencoded, zones/timetable sérialisés en JSON (comme ioBroker)
    - query_json : home_id/schedule_id/name en query string, le reste en JSON (comme pyatmo)
    """
    fields = {k: v for k, v in fields.items() if v is not None}
    if encoding == "json":
        return {"json": fields}
    if encoding == "form":
        return {
            k: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
            if isinstance(v, (list, dict))
            else str(v)
            for k, v in fields.items()
        }
    if encoding == "query_json":
        return {
            "params": {k: v for k, v in fields.items() if k in _QUERY_FIELDS},
            "json": {k: v for k, v in fields.items() if k not in _QUERY_FIELDS},
        }
    raise ScheduleValidationError(
        f"Encodage « {encoding} » inconnu (attendu : {', '.join(ENCODINGS)})."
    )


def api_error(data: Any) -> str | None:
    """Message d'erreur Netatmo, y compris quand status == "ok" mais body.error présent."""
    if not isinstance(data, dict):
        return f"réponse inattendue : {data}"
    body = data.get("body")
    error = data.get("error") or (body.get("error") if isinstance(body, dict) else None)
    if error:
        if isinstance(error, dict):
            return f"{error.get('message', error)} (code {error.get('code', '?')})"
        return str(error)
    if data.get("status") != "ok":
        return f"statut « {data.get('status')} »"
    return None
