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

/* ---------------- v0.4.1 : ajout de zone ---------------- */

test("nom de nouvelle zone : obligatoire, unique, sans virgule", () => {
  const { zones } = setup();
  assert.equal(L.zoneNameError(zones, ""), "Le nom de la zone est obligatoire.");
  assert.equal(L.zoneNameError(zones, "   "), "Le nom de la zone est obligatoire.");
  assert.equal(L.zoneNameError(zones, "Matin, tôt"), "Le nom de la zone ne doit pas contenir de virgule (ni de point-virgule).");
  assert.match(L.zoneNameError(zones, "a;b"), /virgule/);
  assert.equal(L.zoneNameError(zones, "nuit"), "Une zone « Nuit » existe déjà dans ce planning.");
  assert.equal(L.zoneNameError(zones, " ECO "), "Une zone « Éco » existe déjà dans ce planning.");
  assert.equal(L.zoneNameError(zones, "Comfort"), "Une zone « Confort » existe déjà dans ce planning.", "nom Netatmo par défaut");
  assert.match(L.zoneNameError(zones, "!!"), /lettre ou un chiffre/);
  assert.equal(L.zoneNameError(zones, "Confort++"), null);
  assert.equal(L.zoneNameError(zones, "21"), null);
});

test("consigne de nouvelle zone : 7–30 °C, pas de 0,5", () => {
  assert.equal(L.zoneTempError(19), null);
  assert.equal(L.zoneTempError("21.5"), null);
  assert.match(L.zoneTempError(6.5), /entre 7 et 30/);
  assert.match(L.zoneTempError(30.5), /entre 7 et 30/);
  assert.match(L.zoneTempError(19.3), /pas de 0,5/);
  assert.match(L.zoneTempError(""), /nombre/);
  assert.match(L.zoneTempError(null), /nombre/);
});

test("ajout : valeurs par défaut, id, couleur distincte, toutes les pièces", () => {
  const { zones } = setup();
  assert.equal(L.nextZoneId(zones), 6);
  const res = L.addZone(zones, { name: " Confort++ " });
  assert.equal(res.error, undefined);
  const z = res.zone;
  assert.deepEqual(
    { id: z.id, name: z.name, type: z.type, temperature: z.temperature, isNew: z.isNew, uniform: z.uniform },
    { id: 6, name: "Confort++", type: "custom", temperature: 19, isNew: true, uniform: true }
  );
  assert.deepEqual(z.rooms, [{ id: "r1", name: "Salon", temperature: 19 }, { id: "r2", name: "Chambre", temperature: 19 }]);
  assert.equal(res.zones.length, 4);
  assert.equal(zones.length, 3, "zones d'origine intactes");
  const res2 = L.addZone(res.zones, { name: "Sieste", type: "eco", temperature: 18.5 });
  assert.equal(res2.zone.id, 7);
  assert.ok(res2.zone.color && res2.zone.color !== z.color, "couleurs distinctes");
  assert.equal(L.addZone(res2.zones, { name: "sieste" }).error, "Une zone « Sieste » existe déjà dans ce planning.");
  assert.match(L.addZone(zones, { name: "X", temperature: 31 }).error, /entre 7 et 30/);
  assert.match(L.addZone(zones, { name: "X", type: "away" }).error, /inconnu/);
  // Les 5 types proposés et leur valeur pour l'action
  assert.deepEqual(L.NEW_ZONE_TYPES.map((t) => [t.label, t.service]), [
    ["Confort", "confort"], ["Nuit", "nuit"], ["Éco", "eco"], ["Confort+", "confort+"], ["Personnalisé", "perso"],
  ]);
});

test("nouvelle zone utilisée dans un créneau : envoyée avec les jours dans le même appel", () => {
  const s = setup();
  const res = L.addZone(s.zones, { name: "Confort++", type: "custom", temperature: 21 });
  s.zones = res.zones;
  assert.equal(L.buildPayload("sched123", s.orig, s) !== null, true, "zone seule = modification");
  assert.deepEqual(L.buildPayload("sched123", s.orig, s), {
    schedule: "sched123",
    zones: [{ zone: "Confort++", type: "perso", temperature: 21 }],
  });
  s.days.mercredi = L.setSlotZone(s.days.mercredi, 1, res.zone.id);
  s.zones[0].temperature = 20;
  s.zones[0].rooms.forEach((r) => (r.temperature = 20));
  assert.deepEqual(L.validateEdit(s.days, s.zones), []);
  assert.deepEqual(L.buildPayload("sched123", s.orig, s), {
    schedule: "sched123",
    days: { mercredi: "00:00 Nuit, 06:30 Confort++, 22:30 Nuit" },
    zones: [
      { zone: "Confort++", type: "perso", temperature: 21 },
      { zone: 0, temperature: 20 },
    ],
  });
  // Texte du jour relu avec la nouvelle zone
  assert.deepEqual(L.textToDay("00:00 Nuit, 06:30 confort++, 22:30 Nuit", s.zones), s.days.mercredi);
  // Nom numérique : désignée par l'id que Netatmo lui donnera
  const r2 = L.addZone(s.zones, { name: "22", type: "comfort_plus", temperature: 22 });
  s.zones = r2.zones;
  s.days.jeudi = L.setSlotZone(s.days.jeudi, 1, r2.zone.id);
  const p = L.buildPayload("sched123", s.orig, s);
  assert.equal(p.days.jeudi, "00:00 Nuit, 06:30 7, 22:30 Nuit");
  assert.deepEqual(p.zones.slice(0, 2), [
    { zone: "Confort++", type: "perso", temperature: 21 },
    { zone: "22", type: "confort+", temperature: 22 },
  ]);
});

test("suppression : seulement une zone ajoutée et inutilisée", () => {
  const s = setup();
  const a = L.addZone(s.zones, { name: "A" });
  const b = L.addZone(a.zones, { name: "B" });
  s.zones = b.zones;
  s.days.lundi = L.setSlotZone(s.days.lundi, 1, b.zone.id);
  assert.match(L.removeZone(s.zones, s.days, 0).error, /enregistrée sur Netatmo/);
  assert.match(L.removeZone(s.zones, s.days, b.zone.id).error, /utilisée \(Lundi\)/);
  // A supprimée : B reprend l'id 6 (celui que Netatmo lui donnera), créneaux suivis
  const r = L.removeZone(s.zones, s.days, a.zone.id);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.zones.map((z) => [z.id, z.name]), [[0, "Confort"], [1, "Nuit"], [5, "Éco"], [6, "B"]]);
  assert.equal(r.days.lundi[1].zone, 6);
  // puis B, une fois libérée
  r.days.lundi = L.setSlotZone(r.days.lundi, 1, 0);
  const r2 = L.removeZone(r.zones, r.days, 6);
  assert.equal(r2.zones.length, 3);
  assert.equal(L.buildPayload("sched123", s.orig, { days: r2.days, zones: r2.zones }), null);
});

test("validation : nom d'une zone ajoutée en double refusé à l'enregistrement", () => {
  const s = setup();
  const res = L.addZone(s.zones, { name: "Matin" });
  res.zones[3].name = "nuit";
  assert.ok(L.validateEdit(s.days, res.zones).includes("Zone « nuit » : Une zone « Nuit » existe déjà dans ce planning."));
});

/* ---------------- v1.0.0 : éditeur ---------------- */

test("décalage du début par pas de 15 min, borné par les voisins", () => {
  const { days } = setup();
  const lundi = days.lundi; // 0 Nuit, 390 Confort, 1350 Nuit
  assert.equal(L.nudgeStart(lundi, 1, 15)[1].start, 405);
  assert.equal(L.nudgeStart(lundi, 1, -15)[1].start, 375);
  assert.equal(L.nudgeStart(lundi, 0, 15), lundi, "00:00 fixe");
  const tight = [{ start: 0, zone: 1 }, { start: 15, zone: 0 }, { start: 30, zone: 1 }];
  assert.equal(L.nudgeStart(tight, 1, -15), tight);
  assert.equal(L.nudgeStart(tight, 1, 15), tight);
  assert.equal(L.nudgeStart([{ start: 0, zone: 1 }, { start: 1425, zone: 0 }], 1, 15).length, 2);
  // heure hors grille : recalée sur le quart d'heure
  assert.equal(L.nudgeStart([{ start: 0, zone: 1 }, { start: 397, zone: 0 }], 1, 15)[1].start, 405);
  assert.equal(L.nudgeStart([{ start: 0, zone: 1 }, { start: 397, zone: 0 }], 1, -15)[1].start, 390);
});

test("créneaux consécutifs de même zone fusionnés à l'envoi", () => {
  const s = setup();
  assert.deepEqual(L.mergeSlots([{ start: 0, zone: 1 }, { start: 60, zone: 1 }, { start: 120, zone: 0 }]), [
    { start: 0, zone: 1 }, { start: 120, zone: 0 }]);
  // diviser puis remettre la même zone : rien à envoyer
  const split = L.splitSlot(s.days.lundi, 1, s.zones);
  s.days.lundi = L.setSlotZone(split.slots, split.index, 0);
  assert.equal(L.buildPayload("sid", s.orig, s), null);
  s.days.lundi = L.setSlotZone(s.days.lundi, 2, 5);
  assert.equal(L.buildPayload("sid", s.orig, s).days.lundi, "00:00 Nuit, 06:30 Confort, 14:30 Éco, 22:30 Nuit");
  s.days.lundi = L.setSlotZone(s.days.lundi, 2, 1);
  assert.equal(L.buildPayload("sid", s.orig, s).days.lundi, "00:00 Nuit, 06:30 Confort, 14:30 Nuit");
});

test("résumé des modifications pour la confirmation", () => {
  const s = setup();
  assert.deepEqual(L.describeChanges(s.orig, s), []);
  s.zones = L.addZone(s.zones, { name: "Confort++", temperature: 21.5 }).zones;
  s.zones[0].temperature = 20;
  s.zones[0].rooms.forEach((r) => (r.temperature = 20));
  s.zones[1].rooms[1].temperature = 15.5;
  s.days.mercredi = L.setSlotZone(s.days.mercredi, 1, 6);
  assert.deepEqual(L.describeChanges(s.orig, s), [
    "Nouvelle zone « Confort++ » (Personnalisé, 21,5 °C)",
    "Consigne « Confort » : 19,5 °C → 20 °C",
    "Consigne « Nuit » : Chambre 15 °C → 15,5 °C",
    "Mercredi : 00:00 Nuit · 06:30 Confort++ · 22:30 Nuit",
  ]);
});
