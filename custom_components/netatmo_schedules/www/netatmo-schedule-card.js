/*
 * Netatmo Schedule Card — affiche la semaine d'un planning de chauffage Netatmo.
 * Fournie par l'intégration netatmo_schedules (chargée automatiquement).
 *
 * type: custom:netatmo-schedule-card
 * entity: sensor.xxx          # optionnel : sinon, onglets avec tous les plannings
 * title: Chauffage            # optionnel
 * show_activate: true         # optionnel : bouton « Activer ce planning »
 * color_mode: temperature     # optionnel : temperature (défaut) ou zone
 * colors:                     # optionnel : couleur imposée par nom de zone
 *   Nuit: "#5b7fd6"
 */

const DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const DAY_SHORT = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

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
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const fmtTemp = (t) => (t === null || t === undefined ? "" : `${String(t).replace(".", ",")}°`);
const fmtHour = (hhmm) => (hhmm.endsWith(":00") ? `${parseInt(hhmm, 10)}h` : hhmm.replace(":", "h"));
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

class NetatmoScheduleCard extends HTMLElement {
  setConfig(config) {
    this._config = { show_activate: true, color_mode: "temperature", ...config };
    this._selected = config.entity || null;
    this._sig = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    // Rafraîchit le repère « maintenant » chaque minute
    this._timer = setInterval(() => {
      if (!this._hass) return;
      this._sig = null;
      this.hass = this._hass;
    }, 60000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
  }

  static getStubConfig() {
    return {};
  }

  getCardSize() {
    return 6;
  }

  set hass(hass) {
    this._hass = hass;
    const entities = this._entities();
    const sig = entities.map((e) => `${e.entity_id}:${e.last_updated}`).join("|") + `|${this._selected}`;
    if (sig === this._sig) return;
    this._sig = sig;
    this._render(entities);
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

  _render(entities) {
    const root = this.shadowRoot;
    if (!entities.length) {
      root.innerHTML = `<ha-card><div class="empty">Aucun planning Netatmo trouvé (intégration netatmo_schedules).</div></ha-card>`;
      return;
    }
    let current = entities.find((e) => e.entity_id === this._selected);
    if (!current) current = entities.find((e) => e.attributes.active) || entities[0];
    this._selected = current.entity_id;
    const a = current.attributes;

    const now = new Date();
    const todayIdx = (now.getDay() + 6) % 7;
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const tabs =
      entities.length > 1
        ? `<div class="tabs">${entities
            .map(
              (e) =>
                `<button class="tab ${e.entity_id === current.entity_id ? "sel" : ""}" data-id="${esc(e.entity_id)}">${
                  e.attributes.active ? '<span class="dot"></span>' : ""
                }${esc(e.attributes.schedule_name)}</button>`
            )
            .join("")}</div>`
        : "";

    // Légende : zones réellement utilisées, triées par consigne décroissante
    const used = new Set();
    for (const d of DAYS) for (const s of a.days?.[d] || []) used.add(s.zone);
    const legend = (a.zones || [])
      .filter((z) => used.has(z.name))
      .sort((x, y) => (y.temperature ?? 0) - (x.temperature ?? 0))
      .map(
        (z) =>
          `<span class="chip"><span class="sw" style="background:${this._color(z.name, z.type, z.temperature)}"></span>${esc(
            z.name
          )}<span class="t">${fmtTemp(z.temperature)}</span></span>`
      )
      .join("");

    const grid = [6, 12, 18].map((h) => `<i class="gl" style="left:${(h / 24) * 100}%"></i>`).join("");

    const rows = DAYS.map((d, i) => {
      const segs = (a.days?.[d] || [])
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
      const isToday = i === todayIdx;
      const marker = isToday && a.active ? `<div class="now" style="left:${(nowMin / 1440) * 100}%"></div>` : "";
      return `<div class="row ${isToday ? "today" : ""}"><div class="day">${DAY_SHORT[i]}</div><div class="bar">${grid}${segs}${marker}</div></div>`;
    }).join("");

    const ticks = [0, 6, 12, 18, 24].map((h) => `<span style="left:${(h / 24) * 100}%">${h}h</span>`).join("");

    const curZone = (a.zones || []).find((z) => z.name === current.state);
    const curColor = this._color(current.state, curZone?.type, a.current_temperature_setpoint);
    const status = a.active
      ? `<div class="now-box">
           <span class="big" style="color:${curColor}">${fmtTemp(a.current_temperature_setpoint)}</span>
           <div class="now-txt"><b>${esc(current.state)}</b>${
          a.next_change
            ? `<span>puis ${esc(a.next_zone)} ${fmtTemp(a.next_temperature_setpoint)} · ${esc(a.next_change)}</span>`
            : ""
        }</div>
           <span class="badge on">Actif</span>
         </div>`
      : `<div class="now-box"><span class="badge">Inactif</span>${
          this._config.show_activate && this._climateFor() ? `<button class="act">Activer ce planning</button>` : ""
        }</div>`;

    root.innerHTML = `
      <style>
        ha-card { padding: 16px 16px 12px; }
        .title { font-size: 1.15em; font-weight: 500; margin-bottom: 12px; }
        .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
        .tab { border: none; background: var(--secondary-background-color, rgba(127,127,127,.12));
               color: var(--secondary-text-color); border-radius: 999px; padding: 5px 12px; cursor: pointer;
               font: inherit; font-size: .85em; display: inline-flex; align-items: center; transition: background .15s; }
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
               border-radius: 999px; padding: 4px 12px; cursor: pointer; font: inherit; font-size: .85em; }
        .row { display: flex; align-items: center; gap: 10px; margin: 5px 0; }
        .day { width: 30px; font-size: .8em; color: var(--secondary-text-color); }
        .row.today .day { color: var(--primary-color); font-weight: 600; }
        .bar { position: relative; flex: 1; height: 26px; }
        .gl { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--divider-color); opacity: .6; }
        .seg { position: absolute; top: 0; bottom: 0; padding: 0 1px; box-sizing: border-box; }
        .fill { height: 100%; border-radius: 6px; display: flex; align-items: center; justify-content: center;
                font-size: .72em; font-weight: 600; color: rgba(255,255,255,.95);
                text-shadow: 0 1px 2px rgba(0,0,0,.25); overflow: hidden; white-space: nowrap; }
        .row:not(.today) .fill { opacity: .82; }
        .now { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; border-radius: 2px;
               background: var(--primary-text-color); box-shadow: 0 0 0 2px var(--card-background-color, #fff); }
        .ticks { position: relative; height: 14px; margin: 4px 0 0 40px; font-size: .7em; color: var(--secondary-text-color); }
        .ticks span { position: absolute; transform: translateX(-50%); }
        .ticks span:first-child { transform: none; } .ticks span:last-child { transform: translateX(-100%); }
        .legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 12px; font-size: .82em; color: var(--primary-text-color); }
        .chip { display: inline-flex; align-items: center; gap: 6px; }
        .chip .t { color: var(--secondary-text-color); }
        .sw { width: 10px; height: 10px; border-radius: 3px; }
        .foot { margin-top: 8px; font-size: .75em; color: var(--secondary-text-color); }
        .empty { padding: 8px; color: var(--secondary-text-color); }
      </style>
      <ha-card>
        ${this._config.title ? `<div class="title">${esc(this._config.title)}</div>` : ""}
        ${tabs}
        ${status}
        ${rows}
        <div class="ticks">${ticks}</div>
        <div class="legend">${legend}</div>
        <div class="foot">Absent ${fmtTemp(a.away_temp)} · Hors-gel ${fmtTemp(a.hg_temp)}</div>
      </ha-card>`;

    root.querySelectorAll(".tab").forEach((b) =>
      b.addEventListener("click", () => {
        this._selected = b.dataset.id;
        this._sig = null;
        this.hass = this._hass;
      })
    );
    const act = root.querySelector(".act");
    if (act) act.addEventListener("click", () => this._activate(current));
  }
}

if (!customElements.get("netatmo-schedule-card")) {
  customElements.define("netatmo-schedule-card", NetatmoScheduleCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "netatmo-schedule-card",
    name: "Planning Netatmo",
    description: "Semaine d'un planning de chauffage Netatmo (zones, horaires, consignes).",
  });
}
