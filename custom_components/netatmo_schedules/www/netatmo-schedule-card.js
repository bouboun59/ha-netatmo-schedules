/*
 * Netatmo Schedule Card — affiche la semaine d'un planning de chauffage Netatmo.
 * Fournie par l'intégration netatmo_schedules (chargée automatiquement).
 *
 * type: custom:netatmo-schedule-card
 * entity: sensor.xxx        # optionnel : sinon, onglets avec tous les plannings
 * title: Chauffage          # optionnel
 * show_activate: true       # optionnel : bouton « Activer ce planning »
 */

const DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];
const DAY_SHORT = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const ZONE_COLORS = {
  comfort: "#f97316",
  comfort_plus: "#dc2626",
  night: "#6366f1",
  eco: "#22c55e",
  away: "#94a3b8",
  frost_guard: "#38bdf8",
  custom: "#eab308",
};
const FALLBACK_COLORS = ["#a855f7", "#14b8a6", "#ec4899", "#84cc16"];

const toMin = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const fmtTemp = (t) => (t === null || t === undefined ? "" : `${String(t).replace(".", ",")}°`);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

class NetatmoScheduleCard extends HTMLElement {
  setConfig(config) {
    this._config = { show_activate: true, ...config };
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

    // Couleurs par zone
    const colors = {};
    let fb = 0;
    for (const z of a.zones || []) {
      colors[z.name] = ZONE_COLORS[z.type] || FALLBACK_COLORS[fb++ % FALLBACK_COLORS.length];
    }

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

    const legend = (a.zones || [])
      .map(
        (z) =>
          `<span class="chip"><span class="sw" style="background:${colors[z.name]}"></span>${esc(z.name)} <b>${fmtTemp(
            z.temperature
          )}</b></span>`
      )
      .join("");

    const rows = DAYS.map((d, i) => {
      const segs = (a.days?.[d] || [])
        .map((s) => {
          const start = toMin(s.start);
          const end = toMin(s.end);
          const left = (start / 1440) * 100;
          const width = ((end - start) / 1440) * 100;
          const label = width > 7 ? fmtTemp(s.temperature) : "";
          return `<div class="seg" style="left:${left}%;width:${width}%;background:${colors[s.zone] || "#888"}" title="${esc(
            `${s.start}–${s.end} · ${s.zone} ${fmtTemp(s.temperature)}`
          )}">${label}</div>`;
        })
        .join("");
      const marker = i === todayIdx && a.active ? `<div class="now" style="left:${(nowMin / 1440) * 100}%"></div>` : "";
      return `<div class="row ${i === todayIdx ? "today" : ""}"><div class="day">${DAY_SHORT[i]}</div><div class="bar">${segs}${marker}</div></div>`;
    }).join("");

    const ticks = [0, 3, 6, 9, 12, 15, 18, 21, 24]
      .map((h) => `<span style="left:${(h / 24) * 100}%">${h}h</span>`)
      .join("");

    const status = a.active
      ? `<span class="badge on">Actif</span> Maintenant : <b>${esc(current.state)} ${fmtTemp(
          a.current_temperature_setpoint
        )}</b>${a.next_change ? ` · ensuite ${esc(a.next_zone)} ${fmtTemp(a.next_temperature_setpoint)} (${esc(a.next_change)})` : ""}`
      : `<span class="badge">Inactif</span>${
          this._config.show_activate && this._climateFor() ? ` <button class="act">Activer ce planning</button>` : ""
        }`;

    root.innerHTML = `
      <style>
        ha-card { padding: 16px; }
        .title { font-size: 1.2em; font-weight: 500; margin-bottom: 8px; }
        .tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
        .tab { border: 1px solid var(--divider-color); background: none; color: var(--primary-text-color);
               border-radius: 16px; padding: 4px 12px; cursor: pointer; font: inherit; font-size: .9em; }
        .tab.sel { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: var(--primary-color); }
        .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #22c55e; margin-right: 6px; vertical-align: middle; }
        .status { font-size: .9em; color: var(--secondary-text-color); margin-bottom: 10px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .status b { color: var(--primary-text-color); }
        .badge { padding: 1px 8px; border-radius: 10px; background: var(--divider-color); font-size: .85em; }
        .badge.on { background: #22c55e; color: #fff; }
        .act { border: none; background: var(--primary-color); color: var(--text-primary-color, #fff); border-radius: 6px; padding: 3px 10px; cursor: pointer; font: inherit; font-size: .85em; }
        .row { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
        .day { width: 32px; font-size: .85em; color: var(--secondary-text-color); }
        .row.today .day { color: var(--primary-text-color); font-weight: 600; }
        .bar { position: relative; flex: 1; height: 24px; border-radius: 4px; overflow: hidden; background: var(--divider-color); }
        .seg { position: absolute; top: 0; bottom: 0; display: flex; align-items: center; justify-content: center;
               font-size: .72em; color: #fff; font-weight: 600; box-shadow: inset -1px 0 0 rgba(0,0,0,.15); }
        .now { position: absolute; top: -2px; bottom: -2px; width: 2px; background: var(--primary-text-color); }
        .ticks { position: relative; height: 14px; margin-left: 40px; font-size: .7em; color: var(--secondary-text-color); }
        .ticks span { position: absolute; transform: translateX(-50%); }
        .ticks span:first-child { transform: none; } .ticks span:last-child { transform: translateX(-100%); }
        .legend { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; font-size: .85em; }
        .chip { display: flex; align-items: center; gap: 5px; }
        .sw { width: 12px; height: 12px; border-radius: 3px; }
        .foot { margin-top: 6px; font-size: .75em; color: var(--secondary-text-color); }
        .empty { padding: 8px; color: var(--secondary-text-color); }
      </style>
      <ha-card>
        ${this._config.title ? `<div class="title">${esc(this._config.title)}</div>` : ""}
        ${tabs}
        <div class="status">${status}</div>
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
