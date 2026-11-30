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

## Exemples de templates

```jinja
{{ state_attr('sensor.plannings_netatmo_travail', 'days')['lundi'] }}
{{ state_attr('sensor.plannings_netatmo_travail', 'next_change') }}
```

## Remarques

- Après une modification d'un planning dans l'appli Netatmo, lancer `netatmo_schedules.refresh`.
- Les attributs `days` et `zones` ne sont pas enregistrés dans l'historique (base de données allégée).
- Dépend de la structure interne de l'intégration Netatmo de Home Assistant : une évolution de celle-ci
  peut nécessiter une mise à jour.
