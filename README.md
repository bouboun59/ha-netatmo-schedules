# Netatmo Schedules pour Home Assistant

Affiche **le contenu** des plannings de chauffage Netatmo (créneaux, zones, consignes) dans Home Assistant.
L'intégration Netatmo officielle n'expose que le nom des plannings ; celle-ci réutilise sa connexion
(aucun nouveau jeton, aucun appel API supplémentaire) et ajoute :

- **un capteur par planning** — état = zone en cours (Confort, Nuit, Éco…), attributs :
  - `active` : planning actuellement appliqué
  - `current_temperature_setpoint`, `next_zone`, `next_temperature_setpoint`, `next_change`
  - `zones` : zones du planning avec consigne par pièce
  - `days` : détail jour par jour (`lundi` … `dimanche`) avec `start`, `end`, `zone`, `temperature`
- **une carte dashboard** `custom:netatmo-schedule-card` : grille de la semaine colorée par zone,
  menu déroulant (ou onglets) pour passer d'un planning à l'autre, repère « maintenant », bouton « Valider ce planning » (v1.1.0),
  et **éditeur visuel** (v0.4.0) pour modifier créneaux et consignes depuis la carte, et y ajouter
  des zones (v0.4.1).
- **une action** `netatmo_schedules.refresh` : force la relecture des plannings depuis le cloud
  (sinon l'intégration Netatmo les relit toutes les 3 h environ).
- **des actions d'écriture** (v0.3.0) : `create_schedule`, `update_schedule`, `copy_schedule`
  (voir ci-dessous).

## Installation (HACS)

1. HACS → menu ⋮ → **Dépôts personnalisés** → `https://github.com/bouboun59/ha-netatmo-schedules`, type **Intégration**.
2. Installer **Netatmo Schedules**, puis redémarrer Home Assistant.
3. Paramètres → Appareils et services → **Ajouter une intégration** → *Netatmo Schedules*.

Prérequis : l'intégration **Netatmo** officielle configurée (cloud).

## Carte

La carte est chargée automatiquement (pas de ressource à ajouter).

```yaml
type: custom:netatmo-schedule-card
title: Chauffage
# entity: sensor.plannings_netatmo_travail   # optionnel : un seul planning
# selector: tabs                             # onglets au lieu du menu déroulant (défaut : dropdown)
# show_activate: false                       # masque le bouton « Valider ce planning »
# activate_action: script.chauffage_choisir_planning  # action appelée pour activer un planning
# activate_field: planning                   # clé du nom du planning (défaut : schedule_name)
# editable: false                            # masque le bouton « Modifier » (éditeur visuel)
# color_mode: temperature                    # ancien rendu : dégradé selon la consigne (défaut : zone)
# colors:                                    # couleur imposée pour une zone (prioritaire)
#   Nuit: "#5b7fd6"
```

Sans `entity`, la carte propose tous les plannings et ouvre le planning actif.

| Option | Défaut | Rôle |
| --- | --- | --- |
| `entity` | — | Un seul planning (pas de menu) |
| `title` | — | Titre de la carte |
| `selector` | `dropdown` | `dropdown` (menu déroulant) ou `tabs` (onglets) |
| `show_activate` | `true` | Bouton « Valider ce planning » (activation) |
| `activate_action` | — | Action `domaine.service` appelée pour activer un planning ; sans elle : `netatmo.set_schedule` sur le thermostat Netatmo |
| `activate_field` | `schedule_name` | Clé des données qui reçoit le nom du planning (avec `activate_action`) |
| `editable` | `true` | Bouton « Modifier » (éditeur visuel) |
| `color_mode` | `zone` | `zone` (palette Braise) ou `temperature` (dégradé) |
| `colors` | — | Couleur imposée par nom de zone (YAML seulement) |

### Choisir le planning de chauffage (v1.1.0)

Le menu déroulant est **l'endroit où l'on choisit le planning de chauffage** :

1. choisir un planning dans le menu ne fait qu'en **afficher l'aperçu** : le planning réellement
   actif ne change pas (pastille verte et « · actif » restent sur lui) ; une ligne discrète sous le
   menu rappelle « Aperçu — planning actif : ● Travail » ;
2. le bouton **« Valider ce planning »**, à droite du menu (dessous sur un écran étroit), active le
   planning affiché ; il n'apparaît que si ce planning n'est pas déjà l'actif ;
3. pendant l'activation, le bouton affiche « Activation… » et le menu est verrouillé ; dès que le
   capteur du planning passe à `active: true`, la carte affiche « Planning « Matin » activé » et la
   pastille verte passe sur lui. Sans confirmation de Netatmo sous 90 s, ou si l'action est refusée,
   un message d'erreur s'affiche et le bouton redevient utilisable.

Par défaut, l'activation appelle `netatmo.set_schedule` (`schedule_name`) sur le thermostat Netatmo.
Pour passer par votre propre script (ex. qui mémorise le choix ou prévient la maison), indiquez-le :

```yaml
type: custom:netatmo-schedule-card
title: Chauffage
activate_action: script.chauffage_choisir_planning
activate_field: planning      # le script reçoit {planning: "<nom du planning>"}
```

Le bouton est masqué en mode édition et avec `show_activate: false`. En onglets
(`selector: tabs`), il se place sous les onglets ; avec `entity` (un seul planning), dans l'encadré
« Inactif ».

### Choix du planning (v1.0.2)

Par défaut (`selector: dropdown`), un **menu déroulant** compact remplace les onglets en haut de
la carte — pratique avec beaucoup de plannings, sur téléphone comme sur tablette murale :

- la liste commence par le **planning actif** (« Travail · actif », pastille verte dans le menu),
  puis les autres par ordre alphabétique (sans tenir compte des accents ni des majuscules) ;
- c'est un `<select>` natif (liste système au doigt, cible de 44 px), aux couleurs du thème HA,
  clair ou sombre ;
- le dernier planning choisi est **mémorisé le temps de la page** (pas de stockage persistant) ;
  s'il disparaît, la carte revient au planning actif ;
- en **mode édition**, le menu est verrouillé : enregistrez ou annulez d'abord vos modifications
  (elles ne sont jamais perdues par un changement de planning).

`selector: tabs` rétablit les onglets (ordre alphabétique, pastille sur le planning actif) ; ils
sont eux aussi verrouillés pendant l'édition. L'option est proposée dans le formulaire de la carte.

La carte se configure aussi **sans YAML** : *Modifier le tableau de bord → Ajouter une carte →
Planning Netatmo* propose un formulaire (planning, titre, choix du planning en menu ou en
onglets, modification autorisée, bouton « Valider », action et champ d'activation, mode de couleur). Seule l'option `colors` reste en YAML.

### Couleurs (v1.0.1)

Par défaut (`color_mode: zone`), chaque zone a sa couleur selon son **type** (attribut `type` des
zones du capteur), avec la palette **« Braise »**, pensée pour les thèmes sombres : deux zones à la
même consigne (Confort+ 20° et une zone perso 20°, Nuit 16° et Éco 16°) restent distinctes.

| Type de zone | Couleur |
| --- | --- |
| `night` (Nuit) | `#3d5a99` |
| `eco` (Éco) | `#2f8a80` |
| `comfort` (Confort) | `#e0a03a` |
| `comfort_plus` (Confort+) | `#e6762f` |
| `custom` (Personnalisé) | `#d24f4f`, puis `#b5568f`, `#8a6fc2`, `#c9894a`, `#4f9fb8`, `#7f9a4a` |
| `away`, `frost_guard`, type inconnu | `#64748b` |

Les zones personnalisées reçoivent ces couleurs dans l'ordre de leur **id** : une zone garde la même
couleur d'un affichage à l'autre (au-delà de 6 zones personnalisées, la liste recommence). Une zone
ajoutée depuis l'éditeur prend la couleur de son type (Personnalisé : la prochaine couleur libre).

Les mêmes couleurs servent partout : grille de la semaine, légende, panneau *Zones* et choix de
zone de l'éditeur, grande consigne « en cours ». Le texte des créneaux est blanc avec une légère
ombre, sauf sur l'ambre de Confort où il passe en brun très sombre (`#1c1406`) pour rester lisible.
Les créneaux sont jointifs, séparés par une fine ligne `rgba(13,22,38,.55)`.

- `color_mode: temperature` rétablit l'ancien rendu (dégradé bleu → violet → ambre → corail →
  rouge selon la consigne, Nuit assombrie).
- `colors:` impose une couleur par **nom** de zone ; elle est prioritaire dans les deux modes.

### Mise en production (v1.0.0)

Configuration conseillée pour le tableau de bord principal (tous les plannings dans le menu
déroulant, éditeur actif) et pour une tablette murale (lecture seule) :

```yaml
# Tableau de bord principal
type: custom:netatmo-schedule-card
title: Chauffage
```

```yaml
# Tablette murale : pas de crayon
type: custom:netatmo-schedule-card
title: Chauffage
editable: false
```

Dans une vue **Sections**, la carte prend toute la largeur par défaut (12 colonnes, 6 au minimum).

### Éditeur visuel

Le bouton **crayon** de l'en-tête modifie le planning affiché (choisi dans le menu), directement
dans la grille de la semaine. Option `editable: false` pour le masquer (ex. tablette murale
en lecture seule).

En édition, la carte est encadrée et son en-tête indique « Modification du planning ». Les créneaux
affichent leur consigne et leur zone, un point orange signale chaque jour modifié, et le compteur
« N modifications non enregistrées » se met à jour à chaque changement. Le bouton **↶** de
l'en-tête annule la dernière modification (jusqu'à 50 étapes), **✕** quitte l'édition et
**Échap** ferme le panneau ouvert.

- **Toucher un créneau** ouvre son panneau juste sous le jour : choix de la zone (avec sa
  couleur), heure de début au choix ou avec **−/+** par pas de 15 min (le premier créneau du jour
  reste à 00:00), **Diviser le créneau** (le coupe en deux), **Supprimer ce créneau** (le
  précédent s'allonge ; pas pour celui de 00:00) et **Copier ce jour vers…** (cases lundi …
  dimanche). Deux créneaux consécutifs de même zone sont fusionnés à l'envoi.
- **Zones et consignes** : consigne de chaque zone de 7 à 30 °C, par pas de 0,5 ; si une zone a des
  consignes différentes selon les pièces, elles sont modifiables pièce par pièce.
- **Ajouter une zone** (en bas du panneau « Zones ») : nom (obligatoire, unique dans le planning,
  sans virgule ni point-virgule), type (Confort, Nuit, Éco, Confort+ ou **Personnalisé**, par
  défaut) et consigne de 7 à 30 °C par pas de 0,5 (19 °C par défaut), appliquée à toutes les pièces.
  Netatmo n'a pas de type « Confort++ » : une zone comme « Confort++ », « 21 » ou « Début aprem »
  est une zone **Personnalisé** nommée librement. La zone apparaît aussitôt (marquée « nouvelle »,
  avec sa propre couleur) dans le choix de zone des créneaux. À l'enregistrement, elle est envoyée
  dans le **même appel** `update_schedule` que les jours modifiés :
  `zones: [{zone: <nom>, type: perso|confort|nuit|eco|confort+, temperature}]` (l'action crée les
  zones avant de lire les jours, qui peuvent donc l'utiliser). Une zone ajoutée et **pas encore
  enregistrée** peut être supprimée (icône corbeille) si aucun créneau ne l'utilise. Les zones déjà
  enregistrées sur Netatmo ne peuvent pas être supprimées depuis la carte : `update_schedule` ne
  sait pas (encore) retirer une zone.
- **Enregistrer sur Netatmo** (actif seulement s'il y a des modifications) : la carte vérifie le
  planning (jours commençant à 00:00, heures croissantes, zones existantes, consignes 7–30 °C),
  affiche la **liste des modifications** (nouvelles zones, consignes avant → après, jours
  modifiés) et demande confirmation, puis appelle
  `netatmo_schedules.update_schedule` avec l'identifiant du planning (`schedule_id`), **seulement
  les jours modifiés** (`"HH:MM Zone, …"`) et **seulement les consignes modifiées**. En cas de refus,
  le message de l'action est affiché et les modifications sont conservées ; sinon « Enregistré »
  s'affiche et le capteur se met à jour après la relecture du planning.
- **Annuler** abandonne toutes les modifications, après confirmation s'il y en a. Rien n'est
  jamais envoyé sans ce clic sur « Enregistrer » puis la confirmation.

Pour essayer l'éditeur sans risque sur un planning de test :

```yaml
type: custom:netatmo-schedule-card
entity: sensor.plannings_netatmo_test_claude
title: Test éditeur
show_activate: false
```

La carte est servie avec un paramètre de version (`netatmo-schedule-card.js?v=1.1.0`) : après une
mise à jour de l'intégration et un redémarrage, le navigateur charge la nouvelle version (au besoin,
vider le cache de l'appli mobile / de la tablette). Si vous aviez ajouté la carte vous-même comme
ressource de tableau de bord, supprimez cette ressource : elle n'est pas nécessaire et peut rester
en cache. La version chargée s'affiche dans la console du navigateur (`NETATMO-SCHEDULE-CARD 1.1.0`).

## Écrire des plannings (actions)

Les jours s'écrivent `"HH:MM Zone, HH:MM Zone, …"` ; **chaque jour commence à `00:00`**.
Clés de jour acceptées : `lundi` … `dimanche` (ou `monday` … `sunday`), plages `lundi-vendredi`,
`samedi-dimanche`, et `tous`. Les zones sont désignées par leur nom, sans tenir compte de la casse,
des accents ni des espaces (`eco` = `Éco`, `confort +` = `Confort+`) ; les noms anglais renvoyés
par Netatmo (`Comfort`, `Night`…) et leur traduction française fonctionnent tous les deux.

Contrôles avant envoi (refus avec un message en français) : chaque jour commence à 00:00, horaires
croissants, zones existantes, consignes entre 7 et 30 °C (zones, `away_temp`, `hg_temp`), au moins
une zone **confort** (type 0) et une zone **nuit** (type 1), pas de zone Absent/Hors-gel (ce sont
`away_temp` / `hg_temp`). Après l'écriture, les plannings sont relus automatiquement (~15 s).
Les entrées redondantes (même zone que le créneau précédent, typiquement le `00:00` d'un jour qui
continue la zone de la veille) ne sont pas envoyées : Netatmo les refuse (« two same consecutive
zone_id in timetable », code 21). Toute réponse Netatmo contenant une erreur (même avec
`status: ok`) fait échouer l'action avec le message et le code Netatmo.
Les actions renvoient `schedule_id`, `name`, `home_id`, `encoding` et `api_response` (statut HTTP
et corps brut renvoyés par Netatmo), utilisables avec `response_variable`. Si Netatmo ne renvoie pas
l'identifiant du planning créé, il est retrouvé par son nom après relecture (`found: false` sinon).
Les nouveaux plannings apparaissent comme capteurs sans redémarrage.

### Encodage de la requête (diagnostic)

Champ avancé `encoding`, pour tester les variantes de l'API Netatmo sans nouvelle version :

| valeur | envoi | défaut pour |
|---|---|---|
| `json` | tout dans le corps JSON | `create_schedule`, `copy_schedule` |
| `form` | tout en `application/x-www-form-urlencoded`, `zones`/`timetable` sérialisés en JSON (comme ioBroker) | — |
| `query_json` | `home_id`/`schedule_id`/`name` dans l'URL, le reste en JSON (comme pyatmo) | `update_schedule` |

La requête et la réponse brute sont journalisées en `debug` :

```yaml
logger:
  logs:
    custom_components.netatmo_schedules: debug
```

### `netatmo_schedules.create_schedule`

Types de zone : `confort` (0), `nuit` (1), `eco` (5), `confort+` (8), `perso` (4). La consigne
`temperature` s'applique à toutes les pièces chauffées ; `rooms` permet des exceptions par pièce.
Le planning créé n'est **pas** activé.

```yaml
action: netatmo_schedules.create_schedule
data:
  name: Test Claude
  zones:
    - { name: Confort+, type: confort+, temperature: 21 }
    - { name: Confort, type: confort, temperature: 19.5 }
    - { name: Nuit, type: nuit, temperature: 16, rooms: { Chambre: 15 } }
    - { name: Éco, type: eco, temperature: 17 }
  days:
    lundi-vendredi: "00:00 Nuit, 06:00 Confort+, 08:00 Éco, 17:30 Confort, 22:30 Nuit"
    samedi: "00:00 Nuit, 08:00 Confort, 23:00 Nuit"
    dimanche: "00:00 Nuit, 08:30 Confort, 22:00 Nuit"
  away_temp: 12   # défaut 12
  hg_temp: 7      # défaut 7
  # home_id: ...  # seulement si plusieurs logements Netatmo
response_variable: nouveau
```

### `netatmo_schedules.update_schedule`

Modification partielle d'un planning désigné par son nom ou son identifiant : seuls les jours
indiqués sont remplacés, les autres sont conservés (le jour suivant garde sa zone de 00:00).

```yaml
action: netatmo_schedules.update_schedule
data:
  schedule: Test Claude
  zones:
    - { zone: Confort, temperature: 20 }          # toutes les pièces
    - { zone: Nuit, rooms: { Chambre: 16.5 } }    # une seule pièce
    # - { zone: Sieste, type: perso, temperature: 18 }  # zone inconnue + type = ajout
  days:
    mercredi: "00:00 Nuit, 06:30 Confort, 12:00 Éco, 22:30 Nuit"
  # new_name: Test Claude v2
  # away_temp: 13
  # hg_temp: 8
```

Ajout de zone : avec un `type`, `zone` désigne une zone **par son nom** ; si aucune zone ne porte
ce nom, elle est ajoutée (id = plus grand id + 1, dans l'ordre de la liste) et peut être utilisée
dans `days` du même appel (les zones sont traitées avant les jours). Depuis la v0.4.1, un nom qui
ne correspond qu'à un alias de type (« Jour », « eco »…) ou à un id (« 3 ») crée bien une nouvelle
zone au lieu de modifier la zone existante ; le nom ne doit contenir ni virgule ni point-virgule.
Exemple (testé) : `zones: [{zone: "Confort++", type: perso, temperature: 21}]` ajoute une zone
Personnalisé « Confort++ » à 21 °C. Retirer une zone existante n'est pas possible avec cette action.

### `netatmo_schedules.copy_schedule`

```yaml
action: netatmo_schedules.copy_schedule
data:
  source: Test Claude
  new_name: Test Claude (copie)
```

La suppression d'un planning n'est pas proposée (endpoint non documenté/confirmé) : la faire
dans l'appli Netatmo.

## Exemples de templates

```jinja
{{ state_attr('sensor.plannings_netatmo_travail', 'days')['lundi'] }}
{{ state_attr('sensor.plannings_netatmo_travail', 'next_change') }}
```

## Remarques

- Après une modification d'un planning dans l'appli Netatmo, lancer `netatmo_schedules.refresh`
  (inutile après les actions d'écriture ci-dessus).
- Les attributs `days` et `zones` ne sont pas enregistrés dans l'historique (base de données allégée).
- Dépend de la structure interne de l'intégration Netatmo de Home Assistant : une évolution de celle-ci
  peut nécessiter une mise à jour.
