from __future__ import annotations

import copy
import importlib.util
import json
import sys
from collections.abc import Callable
from functools import cache
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND

_SCRIPT = BACKEND / "ci_scripts" / "check_sienna_registry_narrowing.py"
_ARTEFACT = (
    BACKEND / "libs" / "tz_ps_sienna" / "src" / "tz_ps_sienna" / "registry" / "sienna.gen.json"
)


@cache
def _check() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_sienna_registry_narrowing", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _committed() -> dict[str, Any]:
    document: dict[str, Any] = json.loads(_ARTEFACT.read_text(encoding="utf-8"))
    return document


def _properties(document: dict[str, Any], type_name: str) -> dict[str, Any]:
    properties: dict[str, Any] = document["modelled_types"][type_name]["schema"]["properties"]
    return properties


def _compare(tmp_path: Path, change: Callable[[dict[str, Any]], None]) -> tuple[int, list[str]]:
    before = _committed()
    after = copy.deepcopy(before)
    change(after)
    before_path = tmp_path / "before.json"
    after_path = tmp_path / "after.json"
    before_path.write_text(json.dumps(before), encoding="utf-8")
    after_path.write_text(json.dumps(after), encoding="utf-8")
    result: tuple[int, list[str]] = _check().run(str(before_path), str(after_path))
    return result


def _accept_integers_only(document: dict[str, Any]) -> None:
    _properties(document, "ThermalStandard")["rating"]["type"] = "integer"


def test_a_bump_that_narrows_an_attribute_is_refused(tmp_path: Path) -> None:
    # Act
    exit_code, blocking = _compare(tmp_path, _accept_integers_only)

    # Assert
    assert exit_code == 1
    assert len(blocking) == 1
    assert "ThermalStandard.rating" in blocking[0]


def _drop_an_operational_state(document: dict[str, Any]) -> None:
    document["definitions"]["OperationalStates"]["enum"].remove("STARTUP")


def _remove_an_attribute(document: dict[str, Any]) -> None:
    del _properties(document, "Line")["rating"]


def _require_an_attribute(document: dict[str, Any]) -> None:
    document["modelled_types"]["ThermalStandard"]["schema"]["required"].append("ramp_limits")


def _raise_a_minimum(document: dict[str, Any]) -> None:
    _properties(document, "ACBus")["base_voltage"]["exclusiveMinimum"] = 10


def _change_a_unit(document: dict[str, Any]) -> None:
    _properties(document, "ThermalStandard")["rating"]["x-units"]["NATURAL_UNITS"] = "kVA"


def _change_a_unit_beside_a_reference(document: dict[str, Any]) -> None:
    limits = _properties(document, "ThermalStandard")["active_power_limits"]
    limits["x-units"]["NATURAL_UNITS"] = "kW"


def _remove_a_modelled_type(document: dict[str, Any]) -> None:
    del document["modelled_types"]["HydroDispatch"]


def _narrow_a_reference(document: dict[str, Any]) -> None:
    document["modelled_types"]["Arc"]["references"]["from_id"]["targets"] = ["ACBus"]


def _narrow_a_branch_and_add_another(document: dict[str, Any]) -> None:
    del document["definitions"]["ThermalGenerationCost"]["properties"]["cost_type"]
    _properties(document, "ThermalStandard")["operation_cost"]["oneOf"].append(
        {"$ref": "#/definitions/StorageCost"}
    )


def _constrain_every_other_property(document: dict[str, Any]) -> None:
    schema = document["modelled_types"]["ThermalStandard"]["schema"]
    schema["additionalProperties"] = {"type": "number"}


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (_drop_an_operational_state, "status"),
        (_remove_an_attribute, "Line.rating"),
        (_require_an_attribute, "ThermalStandard.ramp_limits"),
        (_raise_a_minimum, "ACBus.base_voltage"),
        (_change_a_unit, "ThermalStandard.rating"),
        (_change_a_unit_beside_a_reference, "ThermalStandard.active_power_limits"),
        (_remove_a_modelled_type, "HydroDispatch"),
        (_narrow_a_reference, "Arc.from_id"),
        (_narrow_a_branch_and_add_another, "ThermalStandard.operation_cost"),
        (_constrain_every_other_property, "ThermalStandard.*"),
    ],
)
def test_each_kind_of_narrowing_is_refused(
    tmp_path: Path, change: Callable[[dict[str, Any]], None], named: str
) -> None:
    exit_code, blocking = _compare(tmp_path, change)

    assert exit_code == 1
    assert blocking and all(named in line for line in blocking), blocking


def _build_document(attribute: dict[str, Any]) -> dict[str, Any]:
    schema = {"type": "object", "properties": {"rating": attribute}}
    return {"modelled_types": {"ThermalStandard": {"schema": schema}}}


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ({"type": "array"}, {"type": "array", "items": {"type": "number"}}),
        (
            {"type": "object", "additionalProperties": {"type": ["number", "string"]}},
            {"type": "object", "additionalProperties": {"type": "number"}},
        ),
    ],
    ids=["items-added", "other-properties-narrowed"],
)
def test_a_narrowed_item_or_other_property_is_refused(
    before: dict[str, Any], after: dict[str, Any]
) -> None:
    blocking, _ = _check().compare(_build_document(before), _build_document(after))

    assert len(blocking) == 1
    assert "ThermalStandard.rating" in blocking[0]


def test_a_narrowed_definition_behind_all_of_is_refused() -> None:
    # Arrange
    attribute = {"allOf": [{"$ref": "#/definitions/Limit"}]}
    before = _build_document(attribute)
    after = _build_document(attribute)
    before["definitions"] = {"Limit": {"type": "number"}}
    after["definitions"] = {"Limit": {"type": "number", "maximum": 1}}

    # Act
    blocking, _ = _check().compare(before, after)

    # Assert
    assert len(blocking) == 1
    assert "allOf" in blocking[0]


def test_a_narrowed_branch_in_a_reordered_list_is_refused() -> None:
    # Arrange
    wide = {"type": ["number", "string"]}
    before = _build_document({"anyOf": [wide, {"type": "string", "maxLength": 10}]})
    after = _build_document({"anyOf": [{"type": "string", "maxLength": 5}, wide]})

    # Act
    blocking, _ = _check().compare(before, after)

    # Assert
    assert len(blocking) == 1
    assert "ThermalStandard.rating.anyOf" in blocking[0]


def test_a_widening_bump_passes(tmp_path: Path) -> None:
    def widen(document: dict[str, Any]) -> None:
        rating = _properties(document, "ThermalStandard")["rating"]
        rating["type"] = ["number", "null"]
        rating["description"] = "Reworded."
        document["definitions"]["OperationalStates"]["enum"].append("STANDBY")
        document["modelled_types"]["ThermalStandard"]["schema"]["required"].remove("rating")
        del document["modelled_types"]["Line"]["outputs"]["flow"]

    exit_code, blocking = _compare(tmp_path, widen)

    assert (exit_code, blocking) == (0, [])


def test_a_reordering_bump_passes(tmp_path: Path) -> None:
    def reorder(document: dict[str, Any]) -> None:
        _properties(document, "ThermalStandard")["operation_cost"]["oneOf"].reverse()

    assert _compare(tmp_path, reorder) == (0, [])


def test_an_unchanged_artefact_passes(tmp_path: Path) -> None:
    assert _compare(tmp_path, lambda document: None) == (0, [])


def test_a_changed_keyword_the_check_does_not_know_is_refused(tmp_path: Path) -> None:
    def add_a_condition(document: dict[str, Any]) -> None:
        _properties(document, "ThermalStandard")["rating"]["multipleOf"] = 5

    exit_code, blocking = _compare(tmp_path, add_a_condition)

    assert exit_code == 1
    assert "multipleOf" in blocking[0]
    assert "teach the check" in blocking[0]


def test_an_unreachable_baseline_fails_only_when_one_is_required(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    check = _check()
    monkeypatch.setattr(check, "BASE_REF", "refs/heads/no-such-ref-for-this-test")

    assert check.main([]) == 0
    assert check.main(["--require-baseline"]) == 1


def test_a_baseline_without_the_artefact_has_nothing_to_compare(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The artefact's first commit: the base ref exists but does not hold it yet.
    check = _check()
    monkeypatch.setattr(check, "BASE_REF", "HEAD")
    monkeypatch.setattr(check, "ARTEFACT", Path("backend/no-such-artefact.json"))

    assert check.main(["--require-baseline"]) == 0


def test_an_unknown_flag_is_refused() -> None:
    assert _check().main(["--require-basline"]) == 2
