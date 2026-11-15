from __future__ import annotations

import importlib
import sys
from dataclasses import replace
from types import ModuleType
from typing import Any, cast

import pytest
from tz_ps_testing.paths import BACKEND

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate, Reference


def _load() -> ModuleType:
    sys.path.insert(0, str(BACKEND))
    try:
        return importlib.import_module("ci_scripts.compute_template_references")
    finally:
        sys.path.remove(str(BACKEND))


def _built(name: str) -> BuiltTemplate:
    template = TEMPLATES[name]
    assert isinstance(template, BuiltTemplate)
    return template


def _wrong(reference: Reference, field: str) -> Reference:
    value = getattr(reference, field)
    if field == "objective":
        return replace(reference, objective=value * 1.001)
    key = next(iter(value))
    recorded = value[key]
    if isinstance(recorded, tuple):
        changed = (recorded[0] * 1.001 + 0.01, *recorded[1:])
    else:
        changed = recorded * 1.001
    return replace(reference, **cast("dict[str, Any]", {field: {**value, key: changed}}))


@pytest.mark.parametrize(
    ("name", "field"),
    [
        ("three-hourly pipeline", "objective"),
        ("unequal weightings", "prices"),
        ("unequal weightings", "measures"),
        ("unequal weightings", "derived_values"),
        ("unequal weightings", "measure_means"),
        ("varying weightings", "constrained_objectives"),
        ("varying weightings", "derived_values"),
        ("varying weightings", "measure_means"),
        ("three-hourly CO2 limit", "derived_values"),
    ],
)
def test_a_recorded_value_that_differs_from_pypsa_is_reported(name: str, field: str) -> None:
    # Arrange
    references = _load()
    template = _built(name)
    broken = replace(template, reference=_wrong(template.reference, field))

    # Act
    differences = references.list_differences(broken)

    # Assert
    assert len(differences) == 1
    assert field != "objective" or "objective" in differences[0]


def test_every_recorded_value_is_reproduced_on_the_current_pins() -> None:
    # Arrange
    references = _load()

    # Act
    differences = {
        name: references.list_differences(template)
        for name, template in TEMPLATES.items()
        if isinstance(template, BuiltTemplate)
    }

    # Assert
    assert differences == {name: [] for name in differences}
