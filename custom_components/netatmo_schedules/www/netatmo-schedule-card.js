/*
 * Netatmo Schedule Card — affiche (et modifie) la semaine d'un planning de chauffage Netatmo.
 * Fournie par l'intégration netatmo_schedules (chargée automatiquement).
 *
 * type: custom:netatmo-schedule-card
 * entity: sensor.xxx          # optionnel : sinon, onglets avec tous les plannings
 * title: Chauffage            # optionnel
 * show_activate: true         # optionnel : bouton « Activer ce planning »
 * editable: true              # optionnel : bouton « Modifier » (éditeur visuel)
 * color_mode: temperature     # optionnel : temperature (défaut) ou zone
 * colors:                     # optionnel : couleur imposée par nom de zone
 *   Nuit: "#5b7fd6"
 */

const CARD_VERSION = "0.4.1"; // = VERSION de const.py (URL de la ressource ?v=…)
const DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const DAY_SHORT = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const MIN_TEMP = 7;
const MAX_TEMP = 30;
const STEP_MIN = 15;

// Dégradé froid → chaud, en fonction de la consigne (°C)
const TEMP_STOPS = [
  [7, [148, 163, 184]], // hors-gel : gris ardoise
  [14, [96, 165, 220]], // bleu doux
  [16, [107, 142, 232]], // bleu nuit
  [17.5, [139, 125, 222]], // violet
  [19, [236, 156, 84]], // ambre
  [20, [232, 120, 84]], // corail
  [22, [214, 88, 82]], // rouge brique
];

// Palette par type de zone (color_mode: zone)
const ZONE_COLORS = {
  night: "#6b8ee8",
  eco: "#5fb3a1",
  comfort: "#eca054",
  comfort_plus: "#e8785a",
  custom: "#d6588a",
  away: "#94a3b8",
  frost_guard: "#7fb6d9",
};

// Types proposés pour une nouvelle zone : clé (attribut `type`), libellé, valeur pour l'action
const NEW_ZONE_TYPES = [
  { key: "comfort", label: "Confort", service: "confort" },
  { key: "night", label: "Nuit", service: "nuit" },
  { key: "eco", label: "Éco", service: "eco" },
  { key: "comfort_plus", label: "Confort+", service: "confort+" },
  { key: "custom", label: "Personnalisé", service: "perso" },
];
const NEW_ZONE_DEFAULT_TYPE = "custom";
const NEW_ZONE_DEFAULT_TEMP = 19;
// Couleurs des zones ajoutées (distinctes du dégradé des consignes et de la palette par type)
const NEW_ZONE_COLORS = ["#14b8a6", "#a855f7", "#84cc16", "#eab308", "#0ea5e9", "#f43f5e", "#64748b", "#c2410c"];
// Noms Netatmo par défaut (anglais) des zones affichées en français : réservés aussi
const DEFAULT_NAMES_EN = { confort: "comfort", "confort+": "comfort+", nuit: "night", eco: "eco" };

const lerp = (a, b, t) => Math.round(a + (b - a) * t);
const tempColor = (t, shade = 0) => {
  const out = (c) => `rgb(${c.map((v) => Math.round(v * (1 - shade))).join(",")})`;
  if (t === null || t === undefined || isNaN(t)) return out([148, 163, 184]);
  if (t <= TEMP_STOPS[0][0]) return out(TEMP_STOPS[0][1]);
  for (let i = 1; i < TEMP_STOPS.length; i++) {
    const [t1, c1] = TEMP_STOPS[i];
    const [t0, c0] = TEMP_STOPS[i - 1];
    if (t <= t1) {
      const k = (t - t0) / (t1 - t0);
      return out([lerp(c0[0], c1[0], k), lerp(c0[1], c1[1], k), lerp(c0[2], c1[2], k)]);
    }
  }
  return out(TEMP_STOPS[TEMP_STOPS.length - 1][1]);
};

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
};
const fmtMin = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const fmtTemp = (t) => (t === null || t === undefined ? "" : `${String(t).replace(".", ",")}°`);
const fmtHour = (hhmm) => (hhmm.endsWith(":00") ? `${parseInt(hhmm, 10)}h` : hhmm.replace(":", "h"));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9+]/g, "");

/* ------------------------------------------------------------------ *
 * Logique pure de l'éditeur (sans DOM, testée avec node)
 *
 * Modèle d'édition :
 *   days  = { lundi: [{ start: <minute du jour>, zone: <id de zone> }, …], … }
 *   zones = [{ id, name, type, temperature, rooms: [{ id, name, temperature }], uniform }]
 * ------------------------------------------------------------------ */

const clone = (o) => JSON.parse(JSON.stringify(o));
const sameId = (a, b) => String(a) === String(b);
const roundHalf = (v) => Math.round(Number(v) * 2) / 2;

/** Zones de l'attribut `zones` -> zones éditables (uniform = même consigne dans toutes les pièces). */
function zonesFromAttributes(zones) {
  return (zones || []).map((z) => {
    const rooms = (z.rooms || []).map((r) => ({ id: String(r.id), name: r.name ?? String(r.id), temperature: r.temperature }));
    const temps = rooms.map((r) => r.temperature).filter((t) => t !== null && t !== undefined);
    const uniform = new Set(temps).size <= 1;
    return { id: z.id, name: z.name, type: z.type, temperature: temps.length ? temps[0] : z.temperature ?? null, rooms, uniform };
  });
}

/** Retrouve l'id d'une zone à partir de son nom affiché (ou de son id). */
function zoneIdByName(zones, name) {
  const exact = zones.find((z) => z.name === name);
  if (exact) return exact.id;
  const n = norm(name);
  const byNorm = zones.find((z) => norm(z.name) === n);
  if (byNorm) return byNorm.id;
  const byId = zones.find((z) => sameId(z.id, name));
  return byId ? byId.id : null;
}

/** Attribut `days` ({lundi: [{start, end, zone, …}]}) -> modèle d'édition. */
function daysFromAttributes(attrDays, zones) {
  const out = {};
  for (const d of DAYS) {
    out[d] = ((attrDays && attrDays[d]) || []).map((s) => ({
      start: toMin(s.start),
      zone: s.zone_id !== undefined ? s.zone_id : zoneIdByName(zones, s.zone),
    }));
  }
  return out;
}

/** Désignation d'une zone dans le texte envoyé : son nom, ou son id si le nom est ambigu / inutilisable. */
function zoneRef(zones, id) {
  const zone = zones.find((z) => sameId(z.id, id));
  if (!zone) return String(id);
  const name = String(zone.name ?? "").trim();
  const ambiguous = zones.filter((z) => norm(z.name) === norm(name)).length !== 1;
  if (!name || ambiguous || /[,;\n]/.test(name) || /^\d+$/.test(name) || /^unknown /i.test(name)) return String(zone.id);
  return name;
}

/** Créneaux d'un jour -> "00:00 Nuit, 06:00 Confort, …" (format de l'action update_schedule). */
function dayToText(slots, zones) {
  return slots.map((s) => `${fmtMin(s.start)} ${zoneRef(zones, s.zone)}`).join(", ");
}

/** "00:00 Nuit, 06:00 Confort" -> créneaux ; lève une Error (message français) si invalide. */
function textToDay(text, zones, dayLabel = "Jour") {
  const items = String(text ?? "")
    .split(/[,;\n]/)
    .map((i) => i.trim())
    .filter(Boolean);
  const slots = [];
  for (const item of items) {
    const m = /^(\d{1,2})\s*[:hH]\s*(\d{2})?\s+(.+?)$/.exec(item);
    if (!m) throw new Error(`${dayLabel} : « ${item} » ne respecte pas le format « HH:MM Zone ».`);
    const h = Number(m[1]);
    const mn = Number(m[2] || 0);
    if (h > 23 || mn > 59) throw new Error(`${dayLabel} : heure « ${item} » invalide.`);
    const id = zoneIdByName(zones, m[3]);
    if (id === null) throw new Error(`${dayLabel} : zone « ${m[3]} » introuvable.`);
    slots.push({ start: h * 60 + mn, zone: id });
  }
  return slots;
}

/** Créneaux d'un jour -> segments [{start, end, zone}] (fin = début du suivant, 1440 pour le dernier). */
function daySegments(slots) {
  return slots.map((s, i) => ({ start: s.start, end: i + 1 < slots.length ? slots[i + 1].start : 1440, zone: s.zone }));
}

/** Heures de début possibles (pas de 15 min) pour le créneau idx, entre ses voisins. */
function startOptions(slots, idx) {
  if (idx <= 0) return [0];
  const lo = slots[idx - 1].start;
  const hi = idx + 1 < slots.length ? slots[idx + 1].start : 1440;
  const opts = [];
  for (let m = Math.ceil((lo + 1) / STEP_MIN) * STEP_MIN; m < hi; m += STEP_MIN) opts.push(m);
  if (!opts.includes(slots[idx].start)) opts.push(slots[idx].start);
  return opts.sort((a, b) => a - b);
}

function setSlotStart(slots, idx, minute) {
  if (idx <= 0) return slots; // 00:00 fixe
  const out = clone(slots);
  out[idx].start = minute;
  return out;
}

function setSlotZone(slots, idx, zoneId) {
  const out = clone(slots);
  out[idx].zone = zoneId;
  return out;
}

/** Supprime un créneau (le précédent s'allonge) ; impossible pour celui de 00:00. */
function deleteSlot(slots, idx) {
  if (idx <= 0 || idx >= slots.length) return slots;
  const out = clone(slots);
  out.splice(idx, 1);
  return out;
}

/** Point de coupe d'un créneau (milieu arrondi au quart d'heure) ; null si trop court. */
function splitPoint(slots, idx) {
  const seg = daySegments(slots)[idx];
  if (!seg) return null;
  let mid = Math.round((seg.start + seg.end) / 2 / STEP_MIN) * STEP_MIN;
  if (mid <= seg.start) mid = Math.ceil((seg.start + 1) / STEP_MIN) * STEP_MIN;
  if (mid >= seg.end) mid = Math.floor((seg.end - 1) / STEP_MIN) * STEP_MIN;
  return mid > seg.start && mid < seg.end ? mid : null;
}

/** Divise le créneau idx : un nouveau créneau commence au milieu (zone = autre zone si possible). */
function splitSlot(slots, idx, zones) {
  const mid = splitPoint(slots, idx);
  if (mid === null) return { slots, index: idx };
  const out = clone(slots);
  const cur = out[idx].zone;
  const next = out[idx + 1] ? out[idx + 1].zone : null;
  const other = (zones || []).find((z) => !sameId(z.id, cur) && !sameId(z.id, next));
  const fallback = (zones || []).find((z) => !sameId(z.id, cur));
  out.splice(idx + 1, 0, { start: mid, zone: (other || fallback || { id: cur }).id });
  return { slots: out, index: idx + 1 };
}

/** Copie la journée `from` vers les jours `targets`. */
function copyDay(days, from, targets) {
  const out = clone(days);
  for (const t of targets || []) if (t !== from && DAYS.includes(t)) out[t] = clone(days[from]);
  return out;
}

/* ---------------- zones ajoutées ---------------- */

/** Noms normalisés déjà pris par une zone (nom affiché + nom Netatmo par défaut). */
function zoneNameKeys(zone) {
  const n = norm(zone.name);
  return DEFAULT_NAMES_EN[n] ? [n, norm(DEFAULT_NAMES_EN[n])] : [n];
}

/** Erreur (français) pour le nom d'une nouvelle zone, ou null s'il est valable. */
function zoneNameError(zones, name, exceptId = null) {
  const n = String(name ?? "").trim();
  if (!n) return "Le nom de la zone est obligatoire.";
  if (/[,;\n]/.test(n)) return "Le nom de la zone ne doit pas contenir de virgule (ni de point-virgule).";
  if (!norm(n)) return "Le nom de la zone doit contenir au moins une lettre ou un chiffre.";
  const dup = (zones || []).find((z) => !sameId(z.id, exceptId) && zoneNameKeys(z).includes(norm(n)));
  if (dup) return `Une zone « ${dup.name} » existe déjà dans ce planning.`;
  return null;
}

/** Erreur (français) pour la consigne d'une nouvelle zone, ou null. */
function zoneTempError(value) {
  const t = Number(value);
  if (value === null || value === undefined || String(value).trim() === "" || isNaN(t)) return "La consigne doit être un nombre.";
  if (t < MIN_TEMP || t > MAX_TEMP) return `La consigne doit être comprise entre ${MIN_TEMP} et ${MAX_TEMP} °C.`;
  if (Math.abs(t * 2 - Math.round(t * 2)) > 1e-9) return "La consigne se règle par pas de 0,5 °C.";
  return null;
}

/** Id que Netatmo donnera à la prochaine zone ajoutée (même règle que l'action : max + 1). */
function nextZoneId(zones) {
  const ids = (zones || []).map((z) => Number(z.id)).filter((n) => Number.isFinite(n));
  return (ids.length ? Math.max(...ids) : -1) + 1;
}

/**
 * Ajoute une zone (non enregistrée) : {name, type, temperature} -> {zones, zone} ou {error}.
 * Les pièces sont celles des zones existantes, toutes à la même consigne.
 */
function addZone(zones, spec) {
  const name = String(spec?.name ?? "").trim();
  const type = spec?.type ?? NEW_ZONE_DEFAULT_TYPE;
  const temperature = spec?.temperature ?? NEW_ZONE_DEFAULT_TEMP;
  const error =
    zoneNameError(zones, name) ||
    (NEW_ZONE_TYPES.some((t) => t.key === type) ? null : `Type de zone « ${type} » inconnu.`) ||
    zoneTempError(temperature);
  if (error) return { error };
  const rooms = [];
  for (const z of zones || []) for (const r of z.rooms || []) if (!rooms.some((x) => sameId(x.id, r.id))) rooms.push({ id: r.id, name: r.name });
  const usedColors = (zones || []).map((z) => z.color).filter(Boolean);
  const color = NEW_ZONE_COLORS.find((c) => !usedColors.includes(c)) || NEW_ZONE_COLORS[usedColors.length % NEW_ZONE_COLORS.length];
  const t = Number(temperature);
  const zone = { id: nextZoneId(zones), name, type, temperature: t, rooms: rooms.map((r) => ({ ...r, temperature: t })), uniform: true, isNew: true, color };
  return { zones: [...clone(zones || []), zone], zone };
}

/** Supprime une zone ajoutée non enregistrée ; refusé si elle est utilisée ou déjà sur Netatmo. */
function removeZone(zones, days, id) {
  const zone = (zones || []).find((z) => sameId(z.id, id));
  if (!zone) return { error: `Zone « ${id} » introuvable.` };
  if (!zone.isNew) return { error: `La zone « ${zone.name} » est enregistrée sur Netatmo : elle ne peut pas être supprimée depuis la carte.` };
  const usedIn = DAYS.filter((d) => ((days && days[d]) || []).some((s) => sameId(s.zone, id)));
  if (usedIn.length) return { error: `La zone « ${zone.name} » est utilisée (${usedIn.map(cap).join(", ")}) : changez d'abord ces créneaux.` };
  const rest = clone(zones.filter((z) => !sameId(z.id, id)));
  // Les zones ajoutées après celle-ci reprennent les ids suivants (comme Netatmo les attribuera)
  const remap = {};
  let next = nextZoneId(rest.filter((z) => !z.isNew));
  for (const z of rest) if (z.isNew) { remap[String(z.id)] = next; z.id = next++; }
  const newDays = clone(days || {});
  for (const d of Object.keys(newDays)) for (const s of newDays[d]) if (remap[String(s.zone)] !== undefined) s.zone = remap[String(s.zone)];
  return { zones: rest, days: newDays };
}

/** Validation avant envoi (mêmes règles que l'action) ; renvoie la liste des erreurs en français. */
function validateEdit(days, zones) {
  const errors = [];
  for (const d of DAYS) {
    const label = cap(d);
    const slots = (days && days[d]) || [];
    if (!slots.length) {
      errors.push(`${label} : aucun créneau.`);
      continue;
    }
    if (slots[0].start !== 0) errors.push(`${label} : le premier créneau doit commencer à 00:00.`);
    slots.forEach((s, i) => {
      if (!Number.isInteger(s.start) || s.start < 0 || s.start > 1439) {
        errors.push(`${label} : heure de début invalide (${s.start}).`);
      } else if (i > 0 && s.start <= slots[i - 1].start) {
        errors.push(`${label} : les horaires doivent être croissants (${fmtMin(s.start)} après ${fmtMin(slots[i - 1].start)}).`);
      }
      if (!zones.some((z) => sameId(z.id, s.zone))) errors.push(`${label} : zone « ${s.zone} » introuvable dans ce planning.`);
    });
  }
  const checkTemp = (value, what) => {
    const t = Number(value);
    if (value === null || value === undefined || value === "" || isNaN(t)) {
      errors.push(`${what} : consigne invalide (nombre attendu).`);
    } else if (t < MIN_TEMP || t > MAX_TEMP) {
      errors.push(`${what} : consigne ${String(t).replace(".", ",")} °C hors limites (${MIN_TEMP} à ${MAX_TEMP} °C).`);
    }
  };
  for (const z of zones) {
    const what = `Zone « ${z.name} »`;
    if (z.isNew) {
      const nameErr = zoneNameError(zones, z.name, z.id);
      if (nameErr) errors.push(`${what} : ${nameErr}`);
    }
    if (z.uniform || !z.rooms.length) checkTemp(z.temperature, what);
    else for (const r of z.rooms) checkTemp(r.temperature, `${what}, pièce ${r.name}`);
  }
  return errors;
}

/** Jours modifiés -> {jour: "HH:MM Zone, …"}. */
function changedDays(origDays, days, zones) {
  const out = {};
  for (const d of DAYS) {
    const a = JSON.stringify((origDays[d] || []).map((s) => [s.start, String(s.zone)]));
    const b = JSON.stringify((days[d] || []).map((s) => [s.start, String(s.zone)]));
    if (a !== b) out[d] = dayToText(days[d], zones);
  }
  return out;
}

/** Consignes modifiées -> [{zone: id, temperature} | {zone: id, rooms: {id_pièce: temp}}]. */
function changedZones(origZones, zones) {
  const out = [];
  for (const z of zones) {
    const o = origZones.find((x) => sameId(x.id, z.id));
    if (!o) continue;
    if (z.uniform || !z.rooms.length) {
      if (Number(z.temperature) !== Number(o.temperature)) out.push({ zone: z.id, temperature: Number(z.temperature) });
    } else {
      const rooms = {};
      for (const r of z.rooms) {
        const orr = o.rooms.find((x) => sameId(x.id, r.id));
        if (!orr || Number(orr.temperature) !== Number(r.temperature)) rooms[String(r.id)] = Number(r.temperature);
      }
      if (Object.keys(rooms).length) out.push({ zone: z.id, rooms });
    }
  }
  return out;
}

/** Zones ajoutées -> [{zone: nom, type: <type de l'action>, temperature}], dans l'ordre d'ajout. */
function newZonesPayload(zones) {
  return (zones || [])
    .filter((z) => z.isNew)
    .map((z) => ({
      zone: String(z.name).trim(),
      type: (NEW_ZONE_TYPES.find((t) => t.key === z.type) || NEW_ZONE_TYPES[NEW_ZONE_TYPES.length - 1]).service,
      temperature: Number(z.temperature),
    }));
}

/** Données de l'action update_schedule, ou null si rien n'a changé. */
function buildPayload(scheduleId, orig, edit) {
  const days = changedDays(orig.days, edit.days, edit.zones);
  // Zones ajoutées d'abord : l'action les crée avant de lire les jours qui les utilisent
  const zones = [...newZonesPayload(edit.zones), ...changedZones(orig.zones, edit.zones)];
  if (!Object.keys(days).length && !zones.length) return null;
  const data = { schedule: scheduleId };
  if (Object.keys(days).length) data.days = days;
  if (zones.length) data.zones = zones;
  return data;
}

const EditorLogic = {
  CARD_VERSION,
  DAYS,
  fmtMin,
  toMin,
  zonesFromAttributes,
  zoneIdByName,
  daysFromAttributes,
  zoneRef,
  dayToText,
  textToDay,
  daySegments,
  startOptions,
  setSlotStart,
  setSlotZone,
  deleteSlot,
  splitPoint,
  splitSlot,
  copyDay,
  validateEdit,
  changedDays,
  changedZones,
  buildPayload,
  roundHalf,
  NEW_ZONE_TYPES,
  zoneNameError,
  zoneTempError,
  nextZoneId,
  addZone,
  removeZone,
  newZonesPayload,
};
if (typeof module !== "undefined" && module.exports) module.exports = EditorLogic;

/* ------------------------------------------------------------------ *
 * Carte
 * ------------------------------------------------------------------ */

const BaseElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

class NetatmoScheduleCard extends BaseElement {
  setConfig(config) {
    this._config = { show_activate: true, editable: true, color_mode: "temperature", ...config };
    this._selected = config.entity || null;
    this._sig = null;
    this._edit = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    // Rafraîchit le repère « maintenant » chaque minute (pas pendant l'édition)
    this._timer = setInterval(() => {
      if (!this._hass || this._edit) return;
      this._sig = null;
      this.hass = this._hass;
    }, 60000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    clearTimeout(this._flashTimer);
  }

  static getStubConfig() {
    return {};
  }

  getCardSize() {
    return this._edit ? 12 : 6;
  }

  set hass(hass) {
    this._hass = hass;
    // En édition, l'état local prime : on ne redessine pas à chaque mise à jour du capteur
    if (this._edit) return;
    const entities = this._entities();
    const sig = entities.map((e) => `${e.entity_id}:${e.last_updated}`).join("|") + `|${this._selected}|${this._flash || ""}`;
    if (sig === this._sig) return;
    this._sig = sig;
    this._render(entities);
  }

  _refresh() {
    this._sig = null;
    if (this._edit) this._render(this._entities());
    else this.hass = this._hass;
  }

  _entities() {
    if (!this._hass) return [];
    if (this._config.entity) {
      const st = this._hass.states[this._config.entity];
      return st ? [st] : [];
    }
    return Object.values(this._hass.states)
      .filter((s) => s.entity_id.startsWith("sensor.") && s.attributes.netatmo_schedule)
      .sort((a, b) => String(a.attributes.schedule_name).localeCompare(String(b.attributes.schedule_name), "fr"));
  }

  _climateFor() {
    return Object.values(this._hass.states).find(
      (s) => s.entity_id.startsWith("climate.") && s.attributes.selected_schedule_id
    );
  }

  _activate(st) {
    const climate = this._climateFor();
    if (!climate) return;
    this._hass.callService("netatmo", "set_schedule", {
      entity_id: climate.entity_id,
      schedule_name: st.attributes.schedule_name,
    });
  }

  _color(zoneName, zoneType, temp) {
    const custom = this._config.colors || {};
    if (custom[zoneName]) return custom[zoneName];
    if (this._config.color_mode === "zone") return ZONE_COLORS[zoneType] || tempColor(temp);
    // Nuit un peu plus sombre pour la distinguer d'une zone Éco à la même consigne
    return tempColor(temp, zoneType === "night" ? 0.22 : 0);
  }

  _zoneColor(zone) {
    if (zone && zone.color && !(this._config.colors || {})[zone.name]) return zone.color;
    return zone ? this._color(zone.name, zone.type, zone.temperature) : tempColor(null);
  }

  /* ---------------- édition : état ---------------- */

  _startEdit(st) {
    const zones = zonesFromAttributes(st.attributes.zones);
    const days = daysFromAttributes(st.attributes.days, zones);
    this._edit = {
      entity_id: st.entity_id,
      schedule_id: st.attributes.schedule_id,
      name: st.attributes.schedule_name,
      orig: { days: clone(days), zones: clone(zones) },
      days,
      zones,
      sel: null, // {day, idx}
      copyTargets: [],
      adding: null, // {name, type, temperature, error} : formulaire « Ajouter une zone »
      errors: [],
      confirm: false,
      saving: false,
    };
    this._flash = null;
    this._refresh();
  }

  _cancelEdit() {
    this._edit = null;
    this._refresh();
  }

  _payload() {
    const e = this._edit;
    return buildPayload(e.schedule_id, e.orig, e);
  }

  _askSave() {
    const e = this._edit;
    if (!this._payload()) return;
    e.errors = validateEdit(e.days, e.zones);
    if (!e.schedule_id) e.errors.push("Identifiant du planning inconnu (attribut schedule_id absent) : mettre à jour l'intégration.");
    e.confirm = !e.errors.length;
    this._refresh();
  }

  async _save() {
    const e = this._edit;
    const data = this._payload();
    e.confirm = false;
    if (!data) return this._refresh();
    e.errors = validateEdit(e.days, e.zones);
    if (e.errors.length) return this._refresh();
    e.saving = true;
    this._refresh();
    try {
      await this._hass.callService("netatmo_schedules", "update_schedule", data);
    } catch (err) {
      if (this._edit !== e) return;
      e.saving = false;
      e.errors = [`Échec de l'enregistrement : ${(err && (err.message || err.error || err.code)) || String(err)}`];
      this._refresh();
      return;
    }
    this._edit = null;
    this._flash = "Enregistré";
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => {
      this._flash = null;
      this._refresh();
    }, 5000);
    this._refresh();
  }

  _touch() {
    // Toute modification annule une demande de confirmation en cours et les anciennes erreurs
    this._edit.confirm = false;
    this._edit.errors = [];
  }

  /* ---------------- rendu ---------------- */

  _render(entities) {
    const root = this.shadowRoot;
    if (!entities.length) {
      root.innerHTML = `<ha-card><div class="empty">Aucun planning Netatmo trouvé (intégration netatmo_schedules).</div></ha-card>`;
      return;
    }
    let current = entities.find((e) => e.entity_id === (this._edit ? this._edit.entity_id : this._selected));
    if (!current) {
      if (this._edit) this._edit = null;
      current = entities.find((e) => e.attributes.active) || entities[0];
    }
    this._selected = current.entity_id;
    const a = current.attributes;
    const ed = this._edit;

    const now = new Date();
    const todayIdx = (now.getDay() + 6) % 7;
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const tabs =
      entities.length > 1 && !ed
        ? `<div class="tabs">${entities
            .map(
              (e) =>
                `<button class="tab ${e.entity_id === current.entity_id ? "sel" : ""}" data-id="${esc(e.entity_id)}">${
                  e.attributes.active ? '<span class="dot"></span>' : ""
                }${esc(e.attributes.schedule_name)}</button>`
            )
            .join("")}</div>`
        : "";

    const canEdit = this._config.editable !== false && !ed;
    const header =
      this._config.title || canEdit || ed
        ? `<div class="head">
             <div class="title">${ed ? `Modifier « ${esc(ed.name)} »` : esc(this._config.title || "")}</div>
             ${this._flash ? `<span class="flash"><ha-icon icon="mdi:check"></ha-icon>${esc(this._flash)}</span>` : ""}
             ${canEdit ? `<button class="icon-btn edit" title="Modifier ce planning" aria-label="Modifier ce planning"><ha-icon icon="mdi:pencil"></ha-icon></button>` : ""}
           </div>`
        : "";

    const zonesView = ed ? ed.zones : zonesFromAttributes(a.zones);
    const zoneById = (id) => zonesView.find((z) => sameId(z.id, id));

    // Légende : zones réellement utilisées, triées par consigne décroissante
    const used = new Set();
    if (ed) for (const d of DAYS) for (const s of ed.days[d]) used.add(String(s.zone));
    else for (const d of DAYS) for (const s of a.days?.[d] || []) used.add(String(zoneIdByName(zonesView, s.zone)));
    const legend = zonesView
      .filter((z) => used.has(String(z.id)))
      .sort((x, y) => (y.temperature ?? 0) - (x.temperature ?? 0))
      .map(
        (z) =>
          `<span class="chip"><span class="sw" style="background:${this._zoneColor(z)}"></span>${esc(z.name)}<span class="t">${fmtTemp(
            z.temperature
          )}</span></span>`
      )
      .join("");

    const grid = [6, 12, 18].map((h) => `<i class="gl" style="left:${(h / 24) * 100}%"></i>`).join("");

    const rows = DAYS.map((d, i) => {
      let segs;
      if (ed) {
        segs = daySegments(ed.days[d])
          .map((s, idx) => {
            const z = zoneById(s.zone);
            const width = ((s.end - s.start) / 1440) * 100;
            const sel = ed.sel && ed.sel.day === d && ed.sel.idx === idx;
            return `<div class="seg" style="left:${(s.start / 1440) * 100}%;width:${width}%">
                <button class="fill slot ${sel ? "selected" : ""}" data-day="${d}" data-idx="${idx}" style="background:${this._zoneColor(z)}"
                  title="${esc(`${fmtMin(s.start)} – ${fmtMin(s.end)} · ${z ? z.name : s.zone} ${fmtTemp(z?.temperature)}`)}"
                  aria-label="${esc(`${cap(d)} ${fmtMin(s.start)} – ${fmtMin(s.end)}, ${z ? z.name : s.zone}`)}">${
              width > 8 ? fmtTemp(z?.temperature) : ""
            }</button></div>`;
          })
          .join("");
      } else {
        segs = (a.days?.[d] || [])
          .map((s) => {
            const start = toMin(s.start);
            const end = toMin(s.end);
            const left = (start / 1440) * 100;
            const width = ((end - start) / 1440) * 100;
            const label = width > 8 ? fmtTemp(s.temperature) : "";
            return `<div class="seg" style="left:${left}%;width:${width}%"><div class="fill" style="background:${this._color(
              s.zone,
              s.zone_type,
              s.temperature
            )}" title="${esc(`${fmtHour(s.start)} – ${fmtHour(s.end)} · ${s.zone} ${fmtTemp(s.temperature)}`)}">${label}</div></div>`;
          })
          .join("");
      }
      const isToday = i === todayIdx;
      const marker = isToday && a.active && !ed ? `<div class="now" style="left:${(nowMin / 1440) * 100}%"></div>` : "";
      return `<div class="row ${isToday ? "today" : ""}"><div class="day">${DAY_SHORT[i]}</div><div class="bar">${grid}${segs}${marker}</div></div>`;
    }).join("");

    const ticks = [0, 6, 12, 18, 24].map((h) => `<span style="left:${(h / 24) * 100}%">${h}h</span>`).join("");

    let status = "";
    if (!ed) {
      const curZone = (a.zones || []).find((z) => z.name === current.state);
      const curColor = this._color(current.state, curZone?.type, a.current_temperature_setpoint);
      status = a.active
        ? `<div class="now-box">
             <span class="big" style="color:${curColor}">${fmtTemp(a.current_temperature_setpoint)}</span>
             <div class="now-txt"><b>${esc(current.state)}</b>${
            a.next_change ? `<span>puis ${esc(a.next_zone)} ${fmtTemp(a.next_temperature_setpoint)} · ${esc(a.next_change)}</span>` : ""
          }</div>
             <span class="badge on">Actif</span>
           </div>`
        : `<div class="now-box"><span class="badge">Inactif</span>${
            this._config.show_activate && this._climateFor() ? `<button class="act">Activer ce planning</button>` : ""
          }</div>`;
    }

    const editTop = ed
      ? `<div class="hint">${
          this._payload()
            ? `<span class="dirty"><ha-icon icon="mdi:circle-medium"></ha-icon>Modifications non enregistrées</span>`
            : "Touchez un créneau pour le modifier."
        }</div>`
      : "";

    root.innerHTML = `
      <style>${STYLE}</style>
      <ha-card class="${ed ? "editing" : ""}">
        ${header}
        ${tabs}
        ${status}
        ${editTop}
        ${rows}
        <div class="ticks">${ticks}</div>
        ${ed ? this._slotPanel() + this._zonesPanel() + this._actionsBar() : `<div class="legend">${legend}</div>
        <div class="foot">Absent ${fmtTemp(a.away_temp)} · Hors-gel ${fmtTemp(a.hg_temp)}</div>`}
      </ha-card>`;

    this._bind(current);
  }

  _slotPanel() {
    const ed = this._edit;
    if (!ed.sel) return "";
    const { day, idx } = ed.sel;
    const slots = ed.days[day];
    const seg = daySegments(slots)[idx];
    if (!seg) return "";
    const zoneBtns = ed.zones
      .map(
        (z) =>
          `<button class="zbtn ${sameId(z.id, seg.zone) ? "on" : ""}" data-zone="${esc(z.id)}" aria-pressed="${sameId(z.id, seg.zone)}">
             <span class="sw" style="background:${this._zoneColor(z)}"></span>${esc(z.name)}<span class="t">${fmtTemp(z.temperature)}</span>${
               z.isNew ? '<span class="new">nouvelle</span>' : ""
             }</button>`
      )
      .join("");
    const startCtl =
      idx === 0
        ? `<span class="fixed">00:00 <small>(fixe)</small></span>`
        : `<select class="start" aria-label="Heure de début">${startOptions(slots, idx)
            .map((m) => `<option value="${m}" ${m === seg.start ? "selected" : ""}>${fmtMin(m)}</option>`)
            .join("")}</select>`;
    const canSplit = splitPoint(slots, idx) !== null;
    const copyBoxes = DAYS.filter((d) => d !== day)
      .map(
        (d) =>
          `<label class="cbox"><input type="checkbox" data-copy="${d}" ${ed.copyTargets.includes(d) ? "checked" : ""}>${cap(d)}</label>`
      )
      .join("");
    return `
      <div class="panel slot-panel">
        <div class="panel-head">
          <b>${cap(day)} · ${fmtMin(seg.start)} – ${fmtMin(seg.end)}</b>
          <button class="icon-btn close" title="Fermer" aria-label="Fermer"><ha-icon icon="mdi:close"></ha-icon></button>
        </div>
        <div class="lbl">Zone</div>
        <div class="zones">${zoneBtns}</div>
        <div class="line"><span class="lbl">Début</span>${startCtl}</div>
        <div class="btns">
          <button class="btn split" ${canSplit ? "" : "disabled"}><ha-icon icon="mdi:call-split"></ha-icon>Diviser / ajouter un créneau après</button>
          <button class="btn danger del" ${idx === 0 ? "disabled title=\"Le créneau de 00:00 ne peut pas être supprimé\"" : ""}><ha-icon icon="mdi:delete-outline"></ha-icon>Supprimer ce créneau</button>
        </div>
        <details class="copy" ${ed.copyTargets.length ? "open" : ""}>
          <summary>Copier ce jour vers…</summary>
          <div class="cboxes">${copyBoxes}</div>
          <div class="btns">
            <button class="btn all-days">Tous</button>
            <button class="btn primary do-copy" ${ed.copyTargets.length ? "" : "disabled"}><ha-icon icon="mdi:content-copy"></ha-icon>Copier ${cap(day)}</button>
          </div>
        </details>
      </div>`;
  }

  _zonesPanel() {
    const ed = this._edit;
    const stepper = (value, attrs, label) => `
      <div class="stepper">
        <button class="icon-btn step" data-delta="-0.5" ${attrs} aria-label="${esc(label)} −0,5">−</button>
        <input type="number" inputmode="decimal" min="${MIN_TEMP}" max="${MAX_TEMP}" step="0.5" value="${value ?? ""}" ${attrs} aria-label="${esc(label)}">
        <span class="unit">°C</span>
        <button class="icon-btn step" data-delta="0.5" ${attrs} aria-label="${esc(label)} +0,5">+</button>
      </div>`;
    const rows = ed.zones
      .map((z) => {
        const typeLabel = z.isNew ? (NEW_ZONE_TYPES.find((t) => t.key === z.type) || {}).label : "";
        const head = `<span class="sw" style="background:${this._zoneColor(z)}"></span><span class="zname">${esc(z.name)}${
          z.isNew ? ` <span class="new">nouvelle · ${esc(typeLabel)}</span>` : ""
        }</span>`;
        const del = z.isNew
          ? `<button class="icon-btn zdel" data-zid="${esc(z.id)}" title="Supprimer la zone" aria-label="Supprimer la zone ${esc(z.name)}"><ha-icon icon="mdi:delete-outline"></ha-icon></button>`
          : "";
        if (z.uniform || !z.rooms.length) {
          return `<div class="zrow">${head}${stepper(z.temperature, `data-zid="${esc(z.id)}"`, `Consigne ${z.name}`)}${del}</div>`;
        }
        const rooms = z.rooms
          .map(
            (r) =>
              `<div class="zrow room"><span class="rname">${esc(r.name)}</span>${stepper(
                r.temperature,
                `data-zid="${esc(z.id)}" data-rid="${esc(r.id)}"`,
                `Consigne ${z.name}, ${r.name}`
              )}</div>`
          )
          .join("");
        return `<div class="zrow">${head}<span class="per-room">consignes par pièce</span></div>${rooms}`;
      })
      .join("");
    const ad = ed.adding;
    const add = ad
      ? `<div class="add-zone" role="group" aria-label="Nouvelle zone">
           <div class="lbl">Nouvelle zone</div>
           <label class="field"><span>Nom</span><input class="nz-name" type="text" maxlength="40" value="${esc(ad.name)}" placeholder="ex. Confort++" aria-invalid="${!!ad.error}"></label>
           <label class="field"><span>Type</span><select class="nz-type">${NEW_ZONE_TYPES.map(
             (t) => `<option value="${t.key}" ${t.key === ad.type ? "selected" : ""}>${t.label}</option>`
           ).join("")}</select></label>
           <label class="field"><span>Consigne</span><span class="stepper">
             <button class="icon-btn nz-step" data-delta="-0.5" aria-label="Consigne −0,5">−</button>
             <input class="nz-temp" type="number" inputmode="decimal" min="${MIN_TEMP}" max="${MAX_TEMP}" step="0.5" value="${esc(ad.temperature)}" aria-label="Consigne de la nouvelle zone">
             <span class="unit">°C</span>
             <button class="icon-btn nz-step" data-delta="0.5" aria-label="Consigne +0,5">+</button>
           </span></label>
           ${ad.error ? `<div class="field-err" role="alert">${esc(ad.error)}</div>` : ""}
           <div class="btns">
             <button class="btn nz-cancel">Annuler</button>
             <button class="btn primary nz-ok"><ha-icon icon="mdi:plus"></ha-icon>Ajouter</button>
           </div>
         </div>`
      : `<div class="btns"><button class="btn add-zone-btn"><ha-icon icon="mdi:plus"></ha-icon>Ajouter une zone</button></div>`;
    return `<details class="panel zones-panel"><summary>Zones (consignes)</summary>${rows}${add}</details>`;
  }

  _actionsBar() {
    const ed = this._edit;
    const dirty = !!this._payload();
    const errors = ed.errors.length
      ? `<div class="errors" role="alert">${ed.errors.map((e) => `<div>${esc(e)}</div>`).join("")}</div>`
      : "";
    const confirm = ed.confirm
      ? `<div class="confirm" role="alertdialog">
           <div>Enregistrer les modifications du planning « ${esc(ed.name)} » sur Netatmo ?</div>
           <div class="btns">
             <button class="btn no">Non</button>
             <button class="btn primary yes">Oui, enregistrer</button>
           </div>
         </div>`
      : "";
    return `${errors}${confirm}
      <div class="actions">
        <button class="btn cancel" ${ed.saving ? "disabled" : ""}>Annuler</button>
        <button class="btn primary save" ${dirty && !ed.saving && !ed.confirm ? "" : "disabled"}>
          ${ed.saving ? "Enregistrement…" : '<ha-icon icon="mdi:cloud-upload-outline"></ha-icon>Enregistrer sur Netatmo'}
        </button>
      </div>`;
  }

  /* ---------------- événements ---------------- */

  _bind(current) {
    const root = this.shadowRoot;
    const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, (e) => fn(el, e)));

    on(".tab", "click", (b) => {
      this._selected = b.dataset.id;
      this._refresh();
    });
    on(".act", "click", () => this._activate(current));
    on(".edit", "click", () => this._startEdit(current));

    const ed = this._edit;
    if (!ed) return;

    on(".slot", "click", (b) => {
      const sel = { day: b.dataset.day, idx: Number(b.dataset.idx) };
      const same = ed.sel && ed.sel.day === sel.day && ed.sel.idx === sel.idx;
      if (!same || !ed.sel) ed.copyTargets = [];
      ed.sel = same ? null : sel;
      this._refresh();
    });
    on(".close", "click", () => {
      ed.sel = null;
      ed.copyTargets = [];
      this._refresh();
    });
    const slotsOf = () => ed.days[ed.sel.day];
    on(".zbtn", "click", (b) => {
      const z = ed.zones.find((x) => sameId(x.id, b.dataset.zone));
      if (!z) return;
      this._touch();
      ed.days[ed.sel.day] = setSlotZone(slotsOf(), ed.sel.idx, z.id);
      this._refresh();
    });
    on(".start", "change", (s) => {
      this._touch();
      ed.days[ed.sel.day] = setSlotStart(slotsOf(), ed.sel.idx, Number(s.value));
      this._refresh();
    });
    on(".split", "click", () => {
      this._touch();
      const res = splitSlot(slotsOf(), ed.sel.idx, ed.zones);
      ed.days[ed.sel.day] = res.slots;
      ed.sel = { day: ed.sel.day, idx: res.index };
      this._refresh();
    });
    on(".del", "click", () => {
      if (ed.sel.idx === 0) return;
      this._touch();
      ed.days[ed.sel.day] = deleteSlot(slotsOf(), ed.sel.idx);
      ed.sel = { day: ed.sel.day, idx: ed.sel.idx - 1 };
      this._refresh();
    });
    on("input[data-copy]", "change", (c) => {
      const d = c.dataset.copy;
      ed.copyTargets = c.checked ? [...new Set([...ed.copyTargets, d])] : ed.copyTargets.filter((x) => x !== d);
      this._refresh();
    });
    on(".all-days", "click", () => {
      ed.copyTargets = DAYS.filter((d) => d !== ed.sel.day);
      this._refresh();
    });
    on(".do-copy", "click", () => {
      this._touch();
      ed.days = copyDay(ed.days, ed.sel.day, ed.copyTargets);
      ed.copyTargets = [];
      this._refresh();
    });

    const setTemp = (el, value) => {
      const z = ed.zones.find((x) => sameId(x.id, el.dataset.zid));
      if (!z) return;
      let v = value === "" || isNaN(Number(value)) ? null : roundHalf(value);
      if (v !== null) v = Math.min(MAX_TEMP, Math.max(MIN_TEMP, v));
      this._touch();
      if (el.dataset.rid !== undefined) {
        const r = z.rooms.find((x) => sameId(x.id, el.dataset.rid));
        if (r) r.temperature = v;
        z.temperature = z.rooms.length ? z.rooms[0].temperature : v;
      } else {
        z.temperature = v;
        z.rooms.forEach((r) => (r.temperature = v));
      }
      this._zonesOpen = true;
      this._refresh();
    };
    on(".step", "click", (b) => {
      const input = b.parentElement.querySelector("input");
      const base = input.value === "" ? 19 : Number(input.value);
      setTemp(b, base + Number(b.dataset.delta));
    });
    on(".stepper input[data-zid]", "change", (i) => setTemp(i, i.value));

    // Ajout / suppression de zone
    const readAdding = () => {
      const ad = ed.adding;
      if (!ad) return;
      const n = root.querySelector(".nz-name");
      const t = root.querySelector(".nz-type");
      const v = root.querySelector(".nz-temp");
      if (n) ad.name = n.value;
      if (t) ad.type = t.value;
      if (v) ad.temperature = v.value;
    };
    on(".add-zone-btn", "click", () => {
      ed.adding = { name: "", type: NEW_ZONE_DEFAULT_TYPE, temperature: NEW_ZONE_DEFAULT_TEMP, error: null };
      this._zonesOpen = true;
      this._refresh();
      const n = root.querySelector(".nz-name");
      if (n) n.focus();
    });
    on(".nz-step", "click", (b) => {
      readAdding();
      const cur = ed.adding.temperature === "" || isNaN(Number(ed.adding.temperature)) ? NEW_ZONE_DEFAULT_TEMP : Number(ed.adding.temperature);
      ed.adding.temperature = Math.min(MAX_TEMP, Math.max(MIN_TEMP, roundHalf(cur + Number(b.dataset.delta))));
      this._refresh();
    });
    on(".nz-cancel", "click", () => {
      ed.adding = null;
      this._refresh();
    });
    const submitZone = () => {
      readAdding();
      const ad = ed.adding;
      const res = addZone(ed.zones, { name: ad.name, type: ad.type, temperature: ad.temperature === "" ? null : Number(ad.temperature) });
      if (res.error) {
        ad.error = res.error;
        this._refresh();
        const n = root.querySelector(".nz-name");
        if (n && /nom/i.test(res.error)) n.focus();
        return;
      }
      this._touch();
      ed.zones = res.zones;
      ed.adding = null;
      this._refresh();
    };
    on(".nz-ok", "click", submitZone);
    on(".nz-name", "keydown", (i, e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitZone();
      }
    });
    on(".zdel", "click", (b) => {
      const res = removeZone(ed.zones, ed.days, b.dataset.zid);
      this._touch();
      if (res.error) {
        ed.errors = [res.error];
      } else {
        ed.zones = res.zones;
        ed.days = res.days;
      }
      this._refresh();
    });
    const zp = root.querySelector(".zones-panel");
    if (zp) {
      if (this._zonesOpen) zp.open = true;
      zp.addEventListener("toggle", () => (this._zonesOpen = zp.open));
    }

    on(".cancel", "click", () => this._cancelEdit());
    on(".save", "click", () => this._askSave());
    on(".no", "click", () => {
      ed.confirm = false;
      this._refresh();
    });
    on(".yes", "click", () => this._save());
  }
}

const STYLE = `
  ha-card { padding: 16px 16px 12px; }
  .head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; min-height: 36px; }
  .title { font-size: 1.15em; font-weight: 500; flex: 1; min-width: 0; }
  .flash { display: inline-flex; align-items: center; gap: 4px; color: #4caf7d; font-size: .85em; font-weight: 500; }
  .flash ha-icon { --mdc-icon-size: 18px; }
  button { font: inherit; }
  .icon-btn { border: none; background: none; color: var(--secondary-text-color); cursor: pointer; border-radius: 50%;
              min-width: 40px; height: 40px; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
  .icon-btn:hover, .icon-btn:focus-visible { background: var(--secondary-background-color, rgba(127,127,127,.12)); color: var(--primary-text-color); }
  .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
  .tab { border: none; background: var(--secondary-background-color, rgba(127,127,127,.12));
         color: var(--secondary-text-color); border-radius: 999px; padding: 5px 12px; cursor: pointer;
         font-size: .85em; display: inline-flex; align-items: center; transition: background .15s; min-height: 32px; }
  .tab:hover { color: var(--primary-text-color); }
  .tab.sel { background: var(--primary-color); color: var(--text-primary-color, #fff); }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: #4caf7d; margin-right: 6px; }
  .tab.sel .dot { background: currentColor; }
  .now-box { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  .big { font-size: 2em; font-weight: 300; line-height: 1; }
  .now-txt { display: flex; flex-direction: column; flex: 1; font-size: .9em; color: var(--secondary-text-color); }
  .now-txt b { color: var(--primary-text-color); font-weight: 500; font-size: 1.05em; }
  .badge { padding: 2px 10px; border-radius: 999px; font-size: .75em; font-weight: 500;
           background: var(--secondary-background-color, rgba(127,127,127,.12)); color: var(--secondary-text-color); }
  .badge.on { background: rgba(76,175,125,.15); color: #4caf7d; }
  .act { border: 1px solid var(--primary-color); background: none; color: var(--primary-color);
         border-radius: 999px; padding: 4px 12px; cursor: pointer; font-size: .85em; min-height: 32px; }
  .row { display: flex; align-items: center; gap: 10px; margin: 5px 0; }
  .day { width: 30px; font-size: .8em; color: var(--secondary-text-color); }
  .row.today .day { color: var(--primary-color); font-weight: 600; }
  .bar { position: relative; flex: 1; height: 26px; }
  .editing .bar { height: 40px; }
  .gl { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--divider-color); opacity: .6; }
  .seg { position: absolute; top: 0; bottom: 0; padding: 0 1px; box-sizing: border-box; }
  .fill { height: 100%; width: 100%; border-radius: 6px; display: flex; align-items: center; justify-content: center;
          font-size: .72em; font-weight: 600; color: rgba(255,255,255,.95); box-sizing: border-box;
          text-shadow: 0 1px 2px rgba(0,0,0,.25); overflow: hidden; white-space: nowrap; }
  .row:not(.today) .fill { opacity: .82; }
  .editing .row .fill { opacity: 1; }
  .slot { border: none; padding: 0; margin: 0; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  .slot:hover { filter: brightness(1.08); }
  .slot.selected { outline: 3px solid var(--primary-text-color); outline-offset: -3px;
                   box-shadow: 0 0 0 2px var(--card-background-color, #fff); position: relative; z-index: 1; }
  .now { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; border-radius: 2px;
         background: var(--primary-text-color); box-shadow: 0 0 0 2px var(--card-background-color, #fff); }
  .ticks { position: relative; height: 14px; margin: 4px 0 0 40px; font-size: .7em; color: var(--secondary-text-color); }
  .ticks span { position: absolute; transform: translateX(-50%); }
  .ticks span:first-child { transform: none; } .ticks span:last-child { transform: translateX(-100%); }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 12px; font-size: .82em; color: var(--primary-text-color); }
  .chip { display: inline-flex; align-items: center; gap: 6px; }
  .chip .t, .zbtn .t { color: var(--secondary-text-color); }
  .sw { width: 12px; height: 12px; border-radius: 3px; flex: none; }
  .foot { margin-top: 8px; font-size: .75em; color: var(--secondary-text-color); }
  .empty { padding: 8px; color: var(--secondary-text-color); }
  .hint { font-size: .85em; color: var(--secondary-text-color); margin-bottom: 8px; min-height: 20px; }
  .dirty { display: inline-flex; align-items: center; color: var(--warning-color, #e6a23c); font-weight: 500; }
  .dirty ha-icon { --mdc-icon-size: 20px; }
  .panel { margin-top: 14px; padding: 12px; border-radius: 12px; border: 1px solid var(--divider-color);
           background: var(--secondary-background-color, rgba(127,127,127,.06)); color: var(--primary-text-color); }
  .panel-head { display: flex; align-items: center; justify-content: space-between; margin: -4px -4px 8px 0; }
  .lbl { font-size: .8em; color: var(--secondary-text-color); margin: 4px 0; }
  .zones { display: flex; flex-wrap: wrap; gap: 6px; }
  .zbtn { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 12px; border-radius: 999px; cursor: pointer;
          border: 1px solid var(--divider-color); background: var(--card-background-color, transparent); color: var(--primary-text-color); }
  .zbtn.on { border: 2px solid var(--primary-color); font-weight: 500; }
  .line { display: flex; align-items: center; gap: 12px; margin: 10px 0; }
  .line .lbl { margin: 0; min-width: 40px; }
  select, .stepper input { min-height: 40px; border-radius: 8px; border: 1px solid var(--divider-color); padding: 0 8px;
          background: var(--card-background-color, transparent); color: var(--primary-text-color); font: inherit; }
  .fixed { color: var(--secondary-text-color); }
  .btns { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 40px; padding: 0 14px;
         border-radius: 999px; cursor: pointer; border: 1px solid var(--divider-color);
         background: var(--card-background-color, transparent); color: var(--primary-text-color); }
  .btn ha-icon { --mdc-icon-size: 18px; }
  .btn.primary { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
  .btn.danger { color: var(--error-color, #db4437); border-color: var(--error-color, #db4437); }
  .btn:disabled { opacity: .45; cursor: default; }
  details summary { cursor: pointer; min-height: 36px; display: flex; align-items: center; font-weight: 500; }
  .copy { margin-top: 12px; border-top: 1px solid var(--divider-color); padding-top: 6px; }
  .cboxes { display: flex; flex-wrap: wrap; gap: 4px 10px; }
  .cbox { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding-right: 6px; cursor: pointer; }
  .cbox input { width: 20px; height: 20px; margin: 0; }
  .zrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-height: 44px; }
  .zrow.room { padding-left: 20px; }
  .zname { flex: 1; font-weight: 500; min-width: 80px; }
  .rname { flex: 1; min-width: 80px; color: var(--secondary-text-color); }
  .per-room { font-size: .8em; color: var(--secondary-text-color); }
  .stepper { display: inline-flex; align-items: center; gap: 4px; }
  .stepper input { width: 64px; text-align: center; }
  .stepper .unit { font-size: .85em; color: var(--secondary-text-color); }
  .step, .nz-step { font-size: 1.3em; border: 1px solid var(--divider-color); }
  .new { font-size: .75em; font-weight: 500; color: var(--primary-color); margin-left: 4px; }
  .add-zone { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--divider-color); display: flex; flex-direction: column; gap: 8px; }
  .field { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .field > span:first-child { min-width: 72px; font-size: .85em; color: var(--secondary-text-color); }
  .field input[type=text] { flex: 1; min-width: 140px; min-height: 40px; border-radius: 8px; border: 1px solid var(--divider-color);
          padding: 0 10px; background: var(--card-background-color, transparent); color: var(--primary-text-color); font: inherit; }
  .field input[aria-invalid=true] { border-color: var(--error-color, #db4437); }
  .field-err { color: var(--error-color, #db4437); font-size: .85em; }
  .errors { margin-top: 12px; padding: 10px 12px; border-radius: 10px; font-size: .9em;
            color: var(--error-color, #db4437); background: rgba(219,68,55,.08); border: 1px solid var(--error-color, #db4437); }
  .confirm { margin-top: 12px; padding: 12px; border-radius: 10px; border: 1px solid var(--primary-color); }
  .confirm .btns { justify-content: flex-end; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
  @media (max-width: 420px) {
    ha-card { padding: 12px 10px 10px; }
    .row { gap: 6px; } .day { width: 26px; } .ticks { margin-left: 32px; }
    .actions .btn, .slot-panel .btns .btn { flex: 1 1 auto; }
  }
`;

if (typeof customElements !== "undefined" && !customElements.get("netatmo-schedule-card")) {
  console.info(`%cNETATMO-SCHEDULE-CARD %c${CARD_VERSION}`, "color:#fff;background:#e8785a;padding:2px 4px", "");
  customElements.define("netatmo-schedule-card", NetatmoScheduleCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "netatmo-schedule-card",
    name: "Planning Netatmo",
    description: "Semaine d'un planning de chauffage Netatmo (zones, horaires, consignes), avec éditeur visuel.",
  });
}
