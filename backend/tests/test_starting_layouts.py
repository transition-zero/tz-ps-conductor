from __future__ import annotations

import json

from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.paths import REPOSITORY

_LAYOUTS = REPOSITORY / "frontend" / "src" / "features" / "visualisation" / "starting-layouts.json"


def _presets_named(framework: str) -> set[str]:
    layouts = json.loads(_LAYOUTS.read_text(encoding="utf-8"))[framework]
    return {entry["preset"] for views in layouts.values() for entry in views if "preset" in entry}


def test_every_preset_a_pypsa_starting_layout_names_is_one_pypsa_offers() -> None:
    # Act
    named = _presets_named("pypsa")

    # Assert
    assert named <= {preset.id for preset in PyPSAFramework().view_presets}


def test_a_calliope_starting_layout_names_no_preset_as_calliope_offers_none() -> None:
    # Act
    named = _presets_named("calliope")

    # Assert
    assert named == set()
