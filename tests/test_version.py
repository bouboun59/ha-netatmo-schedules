"""Version cohérente : manifest, const.py et carte (l'URL de la carte porte ?v=VERSION)."""
import json
import pathlib
import re

BASE = pathlib.Path(__file__).parents[1] / "custom_components" / "netatmo_schedules"


def test_versions_alignees():
    manifest = json.loads((BASE / "manifest.json").read_text())["version"]
    const = re.search(r'^VERSION = "([^"]+)"', (BASE / "const.py").read_text(), re.M).group(1)
    card = re.search(r'const CARD_VERSION = "([^"]+)"', (BASE / "www" / "netatmo-schedule-card.js").read_text()).group(1)
    assert manifest == const == card
