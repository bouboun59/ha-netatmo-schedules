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
  onglets pour passer d'un planning à l'autre, repère « maintenant », bouton « Activer ce planning ».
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
# show_activate: false                       # masque le bouton « Activer ce planning »
# color_mode: zone                           # couleurs par type de zone (défaut : par consigne)
# colors:                                    # couleur imposée pour une zone
#   Nuit: "#5b7fd6"
```

Sans `entity`, la carte affiche tous les plannings en onglets et ouvre le planning actif.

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
