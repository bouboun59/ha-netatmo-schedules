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
  assert.equal(z.color, "#d24f4f", "1re zone personnalisée : 1re couleur Braise personnalisée");
  assert.equal(res2.zone.color, "#2f8a80", "zone ajoutée de type Éco : couleur Éco");
  const res3 = L.addZone(res2.zones, { name: "Télétravail", type: "custom", temperature: 20 });
  assert.equal(res3.zone.color, "#b5568f", "Personnalisé : prochaine couleur personnalisée libre");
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

const pal = (zones) => L.zoneColors(zones);

test("couleurs Braise : une couleur par type de zone", () => {
  const zones = [
    { id: 0, type: "comfort" }, { id: 1, type: "night" }, { id: 2, type: "eco" }, { id: 3, type: "comfort_plus" },
    { id: 4, type: "away" }, { id: 5, type: "frost_guard" }, { id: 6, type: "mystere" }, { id: 7 },
  ];
  assert.deepEqual(pal(zones), {
    0: "#e0a03a", 1: "#3d5a99", 2: "#2f8a80", 3: "#e6762f", 4: "#64748b", 5: "#64748b", 6: "#64748b", 7: "#64748b",
  });
});

test("couleurs Braise : zones personnalisées dans l'ordre des ids, stables, en boucle", () => {
  const customs = [9, 2, 14, 3, 7, 11, 20].map((id) => ({ id, type: "custom" }));
  const a = pal(customs);
  assert.deepEqual([2, 3, 7, 9, 11, 14, 20].map((id) => a[id]), [...L.CUSTOM_COLORS, L.CUSTOM_COLORS[0]]);
  assert.deepEqual(L.CUSTOM_COLORS, ["#d24f4f", "#b5568f", "#8a6fc2", "#c9894a", "#4f9fb8", "#7f9a4a"]);
  // Même résultat quel que soit l'ordre d'arrivée des zones
  assert.deepEqual(pal([...customs].reverse()), a);
  // Ids en chaîne triés numériquement (\"10\" après \"9\")
  const b = pal([{ id: "10", type: "custom" }, { id: "9", type: "custom" }]);
  assert.deepEqual([b["9"], b["10"]], ["#d24f4f", "#b5568f"]);
  // Planning « Travail » : Confort+ et Confort++ à la même consigne n'ont plus la même couleur
  const travail = [
    { id: 0, name: "Confort+", type: "comfort_plus", temperature: 20 },
    { id: 4, name: "Confort++", type: "custom", temperature: 20 },
    { id: 1, name: "Nuit", type: "night", temperature: 16 },
    { id: 2, name: "Éco", type: "eco", temperature: 16 },
  ];
  const c = pal(travail);
  assert.notEqual(c[0], c[4]);
  assert.notEqual(c[1], c[2]);
});

test("couleur d'une zone : colors: prioritaire, zone par défaut, temperature toujours disponible", () => {
  const zones = [
    { id: 0, name: "Confort", type: "comfort", temperature: 19.5 },
    { id: 1, name: "Nuit", type: "night", temperature: 16 },
    { id: 3, name: "Sieste", type: "custom", temperature: 18, color: "#d24f4f" },
  ];
  const p = pal(zones);
  const col = (cfg, z) => L.cardZoneColor(cfg, z, p);
  // Défaut (pas de color_mode) = palette Braise
  assert.equal(col({}, zones[0]), "#e0a03a");
  assert.equal(col({ color_mode: "zone" }, zones[1]), "#3d5a99");
  assert.equal(col({}, zones[2]), "#d24f4f");
  // colors: par nom de zone, quel que soit le mode
  assert.equal(col({ colors: { Nuit: "#123456" } }, zones[1]), "#123456");
  assert.equal(col({ color_mode: "temperature", colors: { Nuit: "#123456" } }, zones[1]), "#123456");
  // Ancien rendu : dégradé selon la consigne, Nuit assombrie
  assert.equal(col({ color_mode: "temperature" }, zones[0]), L.tempColor(19.5));
  assert.equal(col({ color_mode: "temperature" }, zones[1]), L.tempColor(16, 0.22));
  assert.match(col({ color_mode: "temperature" }, zones[0]), /^rgb\(/);
  // Zone absente : gris
  assert.equal(col({}, null), "#64748b");
  // Carte de couleur fournie par la carte (bouton Modifier → mêmes ids)
  assert.equal(L.cardZoneColor({}, zones[0]), "#e0a03a", "sans palette précalculée");
});

test("texte des créneaux lisible : blanc, brun sombre seulement sur l'ambre Confort", () => {
  for (const [type, c] of Object.entries(L.ZONE_COLORS)) {
    const fg = L.textColorOn(c);
    assert.equal(fg, type === "comfort" ? L.TEXT_DARK : L.TEXT_LIGHT, type);
    assert.ok(L.contrast(c, fg) >= 2.9, `${type} ${c} : contraste ${L.contrast(c, fg).toFixed(2)}`);
  }
  for (const c of L.CUSTOM_COLORS) {
    assert.equal(L.textColorOn(c), L.TEXT_LIGHT, c);
    assert.ok(L.contrast(c, "#fff") >= 2.9, c);
  }
  assert.ok(L.contrast("#e0a03a", L.TEXT_DARK) > 7, "Confort : texte sombre bien contrasté");
  assert.equal(L.textColorOn("rgb(236,156,84)"), L.TEXT_DARK, "rgb() reconnu");
  assert.equal(L.textColorOn("var(--x)"), L.TEXT_LIGHT, "couleur inconnue : blanc");
});

/* ---------------- v1.0.2 : choix du planning (menu déroulant) ---------------- */

const sched = (name, active = false) => ({
  entity_id: `sensor.plannings_netatmo_${L.foldName(name).replace(/[^a-z0-9]+/g, "_")}`,
  attributes: { netatmo_schedule: true, schedule_name: name, active },
});
const MES_PLANNINGS = () => [
  sched("Travail", true),
  sched("Matin"),
  sched("Alamaison"),
  sched("optimal"),
  sched("Standard avec poele"),
  sched("Standard avec poele WE"),
  sched("Test Claude"),
  sched("Test Claude (copie)"),
];

test("menu : planning actif en premier, puis alphabétique (accents/majuscules ignorés)", () => {
  const names = L.sortSchedules(MES_PLANNINGS()).map((e) => e.attributes.schedule_name);
  assert.deepEqual(names, [
    "Travail",
    "Alamaison",
    "Matin",
    "optimal",
    "Standard avec poele",
    "Standard avec poele WE",
    "Test Claude",
    "Test Claude (copie)",
  ]);
  // Accents et majuscules : « Éco » se range avec les « e », « été » avant « Zèbre »
  const others = [sched("Zèbre"), sched("été"), sched("Eco nuit"), sched("Éco"), sched("absent")];
  assert.deepEqual(
    L.sortSchedules(others).map((e) => e.attributes.schedule_name),
    ["absent", "Éco", "Eco nuit", "été", "Zèbre"]
  );
  // Aucun planning actif : purement alphabétique ; entrée non modifiée
  const list = MES_PLANNINGS().map((e) => ({ ...e, attributes: { ...e.attributes, active: false } }));
  const before = list.map((e) => e.entity_id);
  assert.equal(L.sortSchedules(list)[0].attributes.schedule_name, "Alamaison");
  assert.deepEqual(list.map((e) => e.entity_id), before, "tri sans effet de bord");
  assert.deepEqual(L.sortSchedules([]), []);
});

test("menu : libellé « · actif » sur le planning actif seulement", () => {
  const [travail, matin] = MES_PLANNINGS();
  assert.equal(L.scheduleOptionLabel(travail), "Travail · actif");
  assert.equal(L.scheduleOptionLabel(matin), "Matin");
});

test("sélection par défaut : actif, sinon mémorisé s'il existe encore", () => {
  const list = MES_PLANNINGS();
  assert.equal(L.defaultSelection(list, null), "sensor.plannings_netatmo_travail");
  assert.equal(L.defaultSelection(list, "sensor.plannings_netatmo_matin"), "sensor.plannings_netatmo_matin");
  // Planning mémorisé disparu : retour au planning actif
  assert.equal(L.defaultSelection(list, "sensor.plannings_netatmo_supprime"), "sensor.plannings_netatmo_travail");
  // Aucun actif : premier de la liste ; liste vide : null
  const none = list.map((e) => ({ ...e, attributes: { ...e.attributes, active: false } }));
  assert.equal(L.defaultSelection(none, null), none[0].entity_id);
  assert.equal(L.defaultSelection([], "x"), null);
});

test("option selector : dropdown par défaut, tabs pour revenir aux onglets", () => {
  assert.equal(L.selectorMode({}), "dropdown");
  assert.equal(L.selectorMode(undefined), "dropdown");
  assert.equal(L.selectorMode({ selector: "dropdown" }), "dropdown");
  assert.equal(L.selectorMode({ selector: "tabs" }), "tabs");
  assert.equal(L.selectorMode({ selector: "TABS" }), "tabs");
  assert.equal(L.selectorMode({ selector: "autre" }), "dropdown", "valeur inconnue : menu déroulant");
});

/* ---------------- v1.1.0 : aperçu + « Valider ce planning » ---------------- */

test("action d'activation : domaine.service valide seulement", () => {
  assert.deepEqual(L.parseServiceAction("script.chauffage_choisir_planning"), { domain: "script", service: "chauffage_choisir_planning" });
  assert.deepEqual(L.parseServiceAction("  netatmo.set_schedule "), { domain: "netatmo", service: "set_schedule" });
  for (const bad of ["", null, undefined, "script", "script.", ".x", "a.b.c", "script.mon script"]) {
    assert.equal(L.parseServiceAction(bad), null, String(bad));
  }
});

test("appel d'activation : activate_action + activate_field, sinon netatmo.set_schedule", () => {
  // Défaut : thermostat Netatmo
  assert.deepEqual(L.activationCall({}, "Matin", "climate.maison"), {
    domain: "netatmo",
    service: "set_schedule",
    data: { entity_id: "climate.maison", schedule_name: "Matin" },
  });
  assert.equal(L.activationCall({}, "Matin", null), null, "pas de thermostat : impossible");
  // Script du propriétaire, champ « planning »
  const cfg = { activate_action: "script.chauffage_choisir_planning", activate_field: "planning" };
  assert.deepEqual(L.activationCall(cfg, "Matin", null), {
    domain: "script",
    service: "chauffage_choisir_planning",
    data: { planning: "Matin" },
  });
  assert.deepEqual(L.activationCall(cfg, "Matin", "climate.maison").data, { planning: "Matin" }, "action prioritaire");
  // Champ par défaut : schedule_name (vide ou absent)
  assert.deepEqual(L.activationCall({ activate_action: "script.x" }, "Travail").data, { schedule_name: "Travail" });
  assert.deepEqual(L.activationCall({ activate_action: "script.x", activate_field: "  " }, "Travail").data, { schedule_name: "Travail" });
  // Action vide : comportement par défaut ; action invalide : rien
  assert.equal(L.activationCall({ activate_action: "" }, "Matin", "climate.maison").service, "set_schedule");
  assert.equal(L.activationCall({ activate_action: "pas une action" }, "Matin", "climate.maison"), null);
});

test("bouton « Valider ce planning » : aperçu d'un planning inactif seulement", () => {
  const [travail, matin] = MES_PLANNINGS(); // Travail actif
  const script = { activate_action: "script.chauffage_choisir_planning", activate_field: "planning" };
  const show = (o) => L.showActivateButton({ config: {}, climateId: "climate.maison", editing: false, pending: false, ...o });
  assert.equal(show({ entity: matin }), true);
  assert.equal(show({ entity: travail }), false, "planning déjà actif : pas de bouton");
  assert.equal(show({ entity: matin, editing: true }), false, "masqué en édition");
  assert.equal(show({ entity: matin, config: { show_activate: false } }), false);
  assert.equal(show({ entity: matin, climateId: null }), false, "ni action ni thermostat");
  assert.equal(show({ entity: matin, climateId: null, config: script }), true, "action configurée sans thermostat");
  assert.equal(show({ entity: matin, config: { activate_action: "invalide" } }), false);
  assert.equal(show({ entity: matin, pending: true }), true, "reste affiché pendant l'activation");
  assert.equal(show({ entity: null }), false);
  assert.equal(L.canActivate({}, "climate.maison"), true);
  assert.equal(L.canActivate({ show_activate: false, ...script }, null), false);
});

test("suivi de l'activation : confirmée par le capteur, délai de 90 s, erreur", () => {
  const [, matin] = MES_PLANNINGS();
  const actif = { ...matin, attributes: { ...matin.attributes, active: true } };
  const entry = { since: 1000, error: null };
  assert.equal(L.ACTIVATE_TIMEOUT_MS, 90000);
  assert.equal(L.activationState(null, matin, 2000), null);
  assert.equal(L.activationState(entry, matin, 2000), "pending");
  assert.equal(L.activationState(entry, matin, 1000 + 89999), "pending");
  assert.equal(L.activationState(entry, matin, 1000 + 90000), "timeout");
  assert.equal(L.activationState(entry, actif, 1000 + 90000), "confirmed", "confirmation prioritaire");
  assert.equal(L.activationState({ since: 1000, error: "refus" }, matin, 2000), "error");
  assert.equal(L.activationState({ since: 1000, error: L.ACTIVATE_TIMEOUT_MSG }, actif, 2000), "confirmed", "confirmation tardive");
  assert.equal(L.ACTIVATE_TIMEOUT_MSG, "Netatmo n'a pas confirmé l'activation");
});

test("menu : pastille et « · actif » suivent l'attribut active, pas l'aperçu", () => {
  const list = MES_PLANNINGS();
  // Aperçu de « Matin » : rien ne change tant que Netatmo n'a pas confirmé
  assert.equal(L.sortSchedules(list)[0].attributes.schedule_name, "Travail");
  assert.equal(L.scheduleOptionLabel(list[1]), "Matin");
  // Confirmation : Matin devient actif
  const after = list.map((e) => ({ ...e, attributes: { ...e.attributes, active: e.attributes.schedule_name === "Matin" } }));
  assert.equal(L.scheduleOptionLabel(L.sortSchedules(after)[0]), "Matin · actif");
  assert.equal(L.scheduleOptionLabel(after[0]), "Travail");
});
