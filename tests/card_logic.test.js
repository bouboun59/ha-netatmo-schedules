// Tests de la logique pure de l'éditeur de la carte : node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const L = require(path.join(__dirname, "../custom_components/netatmo_schedules/www/netatmo-schedule-card.js"));

const ATTR_ZONES = [
  { id: 0, name: "Confort", type: "comfort", temperature: 19.5, rooms: [{ id: "r1", name: "Salon", temperature: 19.5 }, { id: "r2", name: "Chambre", temperature: 19.5 }] },
  { id: 1, name: "Nuit", type: "night", temperature: 16, rooms: [{ id: "r1", name: "Salon", temperature: 16 }, { id: "r2", name: "Chambre", temperature: 15 }] },
  { id: 5, name: "Éco", type: "eco", temperature: 17, rooms: [{ id: "r1", name: "Salon", temperature: 17 }, { id: "r2", name: "Chambre", temperature: 17 }] },
];
const day = (...segs) => segs.map(([start, end, zone]) => ({ start, end, zone, zone_type: null, temperature: null }));
const ATTR_DAYS = {};
for (const d of L.DAYS) ATTR_DAYS[d] = day(["00:00", "06:30", "Nuit"], ["06:30", "22:30", "Confort"], ["22:30", "24:00", "Nuit"]);
ATTR_DAYS.dimanche = day(["00:00", "24:00", "Nuit"]);

const setup = () => {
  const zones = L.zonesFromAttributes(ATTR_ZONES);
  const days = L.daysFromAttributes(ATTR_DAYS, zones);
  return { zones, days, orig: JSON.parse(JSON.stringify({ zones, days })) };
};

test("zones : uniformité par pièce", () => {
  const { zones } = setup();
  assert.equal(zones[0].uniform, true);
  assert.equal(zones[1].uniform, false);
  assert.deepEqual(zones[1].rooms.map((r) => r.temperature), [16, 15]);
});

test("grille -> texte -> grille (aller-retour)", () => {
  const { zones, days } = setup();
  assert.deepEqual(days.lundi, [{ start: 0, zone: 1 }, { start: 390, zone: 0 }, { start: 1350, zone: 1 }]);
  const text = L.dayToText(days.lundi, zones);
  assert.equal(text, "00:00 Nuit, 06:30 Confort, 22:30 Nuit");
  assert.deepEqual(L.textToDay(text, zones), days.lundi);
  assert.deepEqual(L.textToDay("0h Nuit; 6h30 confort\n22:30 nuit", zones), days.lundi);
  assert.deepEqual(L.textToDay("00:00 eco", zones), [{ start: 0, zone: 5 }]);
  assert.throws(() => L.textToDay("00:00 Inconnue", zones, "Lundi"), /Lundi : zone « Inconnue » introuvable/);
  assert.throws(() => L.textToDay("25:00 Nuit", zones), /invalide/);
  assert.throws(() => L.textToDay("midi Nuit", zones), /format « HH:MM Zone »/);
});

test("zone désignée par son id si le nom est ambigu ou contient une virgule", () => {
  const zones = [
    { id: 0, name: "Jour", rooms: [] },
    { id: 4, name: "jour", rooms: [] },
    { id: 7, name: "Sieste, courte", rooms: [] },
    { id: 8, name: "12", rooms: [] },
  ];
  assert.equal(L.zoneRef(zones, 0), "0");
  assert.equal(L.zoneRef(zones, 7), "7");
  assert.equal(L.zoneRef(zones, 8), "8");
  assert.equal(L.dayToText([{ start: 0, zone: 4 }, { start: 600, zone: 7 }], zones), "00:00 4, 10:00 7");
});

test("segments et heures de début (pas de 15 min, entre les voisins)", () => {
  const { days } = setup();
  assert.deepEqual(L.daySegments(days.lundi).map((s) => [s.start, s.end]), [[0, 390], [390, 1350], [1350, 1440]]);
  assert.deepEqual(L.startOptions(days.lundi, 0), [0]);
  const opts = L.startOptions(days.lundi, 1);
  assert.equal(opts[0], 15);
  assert.equal(opts[opts.length - 1], 1335);
  assert.ok(opts.includes(390) && opts.every((m) => m % 15 === 0));
  const last = L.startOptions(days.lundi, 2);
  assert.equal(last[last.length - 1], 1425);
  // heure hors grille conservée
  assert.ok(L.startOptions([{ start: 0, zone: 1 }, { start: 397, zone: 0 }], 1).includes(397));
});

test("opérations : début, zone, suppression, division, copie", () => {
  const { zones, days } = setup();
  assert.deepEqual(L.setSlotStart(days.lundi, 0, 60), days.lundi, "00:00 non modifiable");
  assert.equal(L.setSlotStart(days.lundi, 1, 420)[1].start, 420);
  assert.equal(L.setSlotZone(days.lundi, 1, 5)[1].zone, 5);
  assert.deepEqual(L.deleteSlot(days.lundi, 0), days.lundi, "00:00 non supprimable");
  assert.deepEqual(L.deleteSlot(days.lundi, 1), [{ start: 0, zone: 1 }, { start: 1350, zone: 1 }]);

  const res = L.splitSlot(days.lundi, 1, zones);
  assert.equal(res.index, 2);
  assert.deepEqual(res.slots[2], { start: 870, zone: 5 });
  assert.equal(res.slots.length, 4);
  // créneau de 15 min : indivisible
  const tiny = [{ start: 0, zone: 1 }, { start: 1425, zone: 0 }];
  assert.equal(L.splitPoint(tiny, 1), null);
  assert.equal(L.splitSlot(tiny, 1, zones).slots, tiny);

  const copied = L.copyDay(days, "dimanche", ["lundi", "samedi", "dimanche", "xx"]);
  assert.deepEqual(copied.lundi, days.dimanche);
  assert.deepEqual(copied.samedi, days.dimanche);
  assert.deepEqual(copied.mardi, days.mardi);
  assert.notEqual(copied.lundi, days.dimanche, "copie profonde");
});

test("validation : mêmes règles que l'action", () => {
  const { zones, days } = setup();
  assert.deepEqual(L.validateEdit(days, zones), []);

  const bad = JSON.parse(JSON.stringify(days));
  bad.lundi[0].start = 30;
  bad.mardi = [{ start: 0, zone: 1 }, { start: 600, zone: 0 }, { start: 500, zone: 1 }];
  bad.mercredi = [];
  bad.jeudi[1].zone = 42;
  const errs = L.validateEdit(bad, zones);
  assert.ok(errs.includes("Lundi : le premier créneau doit commencer à 00:00."));
  assert.ok(errs.includes("Mardi : les horaires doivent être croissants (08:20 après 10:00)."));
  assert.ok(errs.includes("Mercredi : aucun créneau."));
  assert.ok(errs.includes("Jeudi : zone « 42 » introuvable dans ce planning."));

  const z = JSON.parse(JSON.stringify(zones));
  z[0].temperature = 31;
  z[1].rooms[1].temperature = 6.5;
  z[2].temperature = null;
  const zerrs = L.validateEdit(days, z);
  assert.ok(zerrs.includes("Zone « Confort » : consigne 31 °C hors limites (7 à 30 °C)."));
  assert.ok(zerrs.includes("Zone « Nuit », pièce Chambre : consigne 6,5 °C hors limites (7 à 30 °C)."));
  assert.ok(zerrs.includes("Zone « Éco » : consigne invalide (nombre attendu)."));
  z[0].temperature = 30;
  z[1].rooms[1].temperature = 7;
  z[2].temperature = 17;
  assert.deepEqual(L.validateEdit(days, z), []);
});

test("payload : seulement les jours et consignes modifiés, schedule = id", () => {
  const s = setup();
  assert.equal(L.buildPayload("sched123", s.orig, s), null, "rien de modifié");

  s.days.mercredi = L.setSlotZone(s.days.mercredi, 1, 5);
  s.days = L.copyDay(s.days, "mercredi", ["jeudi"]);
  s.zones[0].temperature = 20;
  s.zones[0].rooms.forEach((r) => (r.temperature = 20));
  s.zones[1].rooms[1].temperature = 15.5;
  assert.deepEqual(L.buildPayload("sched123", s.orig, s), {
    schedule: "sched123",
    days: {
      mercredi: "00:00 Nuit, 06:30 Éco, 22:30 Nuit",
      jeudi: "00:00 Nuit, 06:30 Éco, 22:30 Nuit",
    },
    zones: [
      { zone: 0, temperature: 20 },
      { zone: 1, rooms: { r2: 15.5 } },
    ],
  });

  // retour à l'état d'origine : plus rien à envoyer
  s.days = JSON.parse(JSON.stringify(s.orig.days));
  s.zones = JSON.parse(JSON.stringify(s.orig.zones));
  assert.equal(L.buildPayload("sched123", s.orig, s), null);
});

test("arrondi au demi-degré", () => {
  assert.equal(L.roundHalf(19.3), 19.5);
  assert.equal(L.roundHalf("18.2"), 18);
});
