"""Décodage des plannings Netatmo (indépendant de Home Assistant, testable)."""

from __future__ import annotations

from typing import Any

from .const import DAYS, MINUTES_PER_DAY, MINUTES_PER_WEEK, ZONE_TYPES

# Noms par défaut renvoyés en anglais par l'API
DEFAULT_NAMES_FR = {
    "comfort": "Confort",
    "comfort+": "Confort +",
    "night": "Nuit",
    "eco": "Éco",
    "away": "Absent",
    "frost guard": "Hors-gel",
}


def fmt_minutes(minutes: int) -> str:
    """Minutes depuis minuit -> 'HH:MM' (1440 -> '24:00')."""
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def zone_info(zone: dict[str, Any], room_names: dict[str, str]) -> dict[str, Any]:
    """Normalise une zone : nom, type, consignes par pièce, consigne principale."""
    ztype = zone.get("type", 0)
    key, default_label = ZONE_TYPES.get(ztype, (f"type_{ztype}", f"Zone {ztype}"))
    name = zone.get("name") or default_label
    if name.startswith("Unknown "):
        name = default_label
    name = DEFAULT_NAMES_FR.get(name.strip().lower(), name)

    rooms = []
    for room in zone.get("rooms", []):
        temp = room.get("therm_setpoint_temperature")
        rooms.append(
            {
                "id": room.get("id"),
                "name": room_names.get(str(room.get("id")), str(room.get("id"))),
                "temperature": temp,
            }
        )
    temps = [r["temperature"] for r in rooms if r["temperature"] is not None]
    return {
        "id": zone.get("id"),
        "name": name,
        "type": key,
        "temperature": temps[0] if temps else None,
        "rooms": rooms,
    }


def build_segments(
    timetable: list[dict[str, Any]], zones: dict[Any, dict[str, Any]]
) -> list[dict[str, Any]]:
    """Construit les créneaux continus de la semaine (début/fin en minutes)."""
    entries = sorted(
        (
            {"m_offset": int(e.get("m_offset", 0)) % MINUTES_PER_WEEK, "zone_id": e.get("zone_id")}
            for e in timetable
        ),
        key=lambda e: e["m_offset"],
    )
    if not entries:
        return []

    segments = []
    # Avant le premier changement de la semaine : c'est la zone du dernier créneau
    # (le planning boucle de dimanche soir à lundi matin).
    if entries[0]["m_offset"] > 0:
        segments.append({"start": 0, "end": entries[0]["m_offset"], "zone_id": entries[-1]["zone_id"]})
    for idx, entry in enumerate(entries):
        end = entries[idx + 1]["m_offset"] if idx + 1 < len(entries) else MINUTES_PER_WEEK
        if end > entry["m_offset"]:
            segments.append({"start": entry["m_offset"], "end": end, "zone_id": entry["zone_id"]})

    # Fusionne les créneaux consécutifs de même zone
    merged: list[dict[str, Any]] = []
    for seg in segments:
        if merged and merged[-1]["zone_id"] == seg["zone_id"] and merged[-1]["end"] == seg["start"]:
            merged[-1]["end"] = seg["end"]
        else:
            merged.append(dict(seg))

    for seg in merged:
        zone = zones.get(seg["zone_id"], {})
        seg["zone"] = zone.get("name", f"Zone {seg['zone_id']}")
        seg["zone_type"] = zone.get("type")
        seg["temperature"] = zone.get("temperature")
    return merged


def split_by_day(segments: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Découpe les créneaux de la semaine en journées (lundi..dimanche)."""
    days: dict[str, list[dict[str, Any]]] = {d: [] for d in DAYS}
    for seg in segments:
        start = seg["start"]
        while start < seg["end"]:
            day_idx = start // MINUTES_PER_DAY
            day_end = (day_idx + 1) * MINUTES_PER_DAY
            end = min(seg["end"], day_end)
            days[DAYS[day_idx]].append(
                {
                    "start": fmt_minutes(start - day_idx * MINUTES_PER_DAY),
                    "end": fmt_minutes(end - day_idx * MINUTES_PER_DAY),
                    "zone": seg["zone"],
                    "zone_type": seg["zone_type"],
                    "temperature": seg["temperature"],
                }
            )
            start = end
    return days


def find_current(segments: list[dict[str, Any]], week_minute: int) -> tuple[dict | None, dict | None]:
    """Retourne (créneau en cours, créneau suivant) pour une minute de la semaine."""
    if not segments:
        return None, None
    for idx, seg in enumerate(segments):
        if seg["start"] <= week_minute < seg["end"]:
            count = len(segments)
            nxt = segments[(idx + 1) % count] if count > 1 else None
            if nxt is not None and nxt["zone_id"] == seg["zone_id"]:
                # Bouclage dimanche -> lundi sur la même zone : le vrai suivant est après
                nxt = segments[(idx + 2) % count] if count > 2 else None
            return seg, nxt
    return None, None


def week_minute_to_label(minute: int) -> str:
    """Minute de la semaine -> 'mardi 06:30'."""
    minute %= MINUTES_PER_WEEK
    day_idx = minute // MINUTES_PER_DAY
    return f"{DAYS[day_idx]} {fmt_minutes(minute - day_idx * MINUTES_PER_DAY)}"
