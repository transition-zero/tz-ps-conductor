from __future__ import annotations

import json
from typing import Any

import pytest
from tz_ps_expressions import (
    Call,
    RollingWindow,
    Shape,
    build_constraint_shape,
    build_derived_shape,
    build_window_text,
    list_built_ins,
    parse_constraint,
    parse_derived_value,
)
from tz_ps_models import ConstraintCheckError, ConstraintSyntaxError
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Quantity,
    Selection,
)
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.paths import REPOSITORY

_PYPSA = PyPSAFramework()

CASES = REPOSITORY / "contracts" / "grammar" / "cases.json"


def _load_constraint_cases() -> list[Any]:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["constraints"]
    return [pytest.param(case, id=case["text"]) for case in cases]


def _load_derived_cases() -> list[Any]:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["derived"]
    return [pytest.param(case, id=case["text"]) for case in cases]


def _load_check_cases() -> list[Any]:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["cases"]
    return [pytest.param(case, id=case["text"]) for case in cases]


def _load_derived_check_cases() -> list[Any]:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["derived"]
    return [pytest.param(case, id=case["text"]) for case in cases]


class _CaseLookup:
    def __init__(self) -> None:
        held = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["attributes"]
        self._facts = {
            name: AttributeFacts(
                AttributeKind(facts["kind"]),
                facts["over_time"],
                facts.get("references"),
                paired_input=facts.get("paired_input"),
            )
            for name, facts in held.items()
        }

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return self._facts.get(f"{component_type}.{attribute}")

    def has_network(self) -> bool:
        return False

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return []


@pytest.mark.parametrize("case", _load_constraint_cases())
def test_each_shared_case_gets_its_verdict_range_and_message(case: dict[str, Any]) -> None:
    # Act
    try:
        parse_constraint(case["text"])
        refusal = None
    except ConstraintSyntaxError as raised:
        refusal = {"position": raised.position, "end": raised.end, "message": raised.message}

    # Assert
    assert refusal == (None if case.get("valid") else case["refusal"])


@pytest.mark.parametrize("case", _load_derived_cases())
def test_each_shared_derived_case_gets_its_verdict_range_and_message(
    case: dict[str, Any],
) -> None:
    # Act
    try:
        parse_derived_value(case["text"])
        refusal = None
    except ConstraintSyntaxError as raised:
        refusal = {"position": raised.position, "end": raised.end, "message": raised.message}

    # Assert
    assert refusal == (None if case.get("valid") else case["refusal"])


def test_a_refusal_does_not_depend_on_what_was_parsed_before() -> None:
    # Arrange
    earlier = 'sum(Link[c="a", b="V"].p_nom) == 0.95 * sum(Link[c="b", b="V b"'
    with pytest.raises(ConstraintSyntaxError):
        parse_constraint(earlier)

    # Act
    with pytest.raises(ConstraintSyntaxError) as raised:
        parse_constraint("sum(TechNode[techs=ccgt, nodes in (A, B)")

    # Assert
    assert raised.value.message == "Expected `,` or `]`, but found the end."


def test_a_rolling_size_padded_with_more_zeros_than_python_reads_is_parsed() -> None:
    # Arrange
    text = f"sum(Generator.p, over=rolling({'0' * 5000}24)) <= 5"

    # Act
    parsed = parse_constraint(text)

    # Assert
    assert isinstance(parsed.left, Call)
    assert parsed.left.window == RollingWindow(24)


def test_a_rolling_size_too_long_for_python_to_read_is_refused_as_too_large() -> None:
    # Arrange
    text = f"sum(Generator.p, over=rolling({'9' * 5000})) <= 5"

    # Act
    with pytest.raises(ConstraintSyntaxError) as raised:
        parse_constraint(text)

    # Assert
    assert raised.value.message == "This number is too large."
    assert (raised.value.position, raised.value.end) == (30, 5030)


@pytest.mark.parametrize("case", _load_check_cases())
def test_each_shared_check_case_gets_its_shape_or_its_refusal(case: dict[str, Any]) -> None:
    # Arrange
    parsed = parse_constraint(case["text"])

    # Act
    outcome: dict[str, dict[str, Any]]
    try:
        shape = build_constraint_shape(parsed, _CaseLookup(), _PYPSA)
        outcome = {"shape": _build_case_shape(shape)}
    except ConstraintCheckError as raised:
        outcome = {
            "refusal": {"position": raised.position, "end": raised.end, "message": raised.message}
        }

    # Assert
    assert outcome == {key: case[key] for key in ("shape", "refusal") if key in case}


def _build_case_shape(shape: Shape) -> dict[str, Any]:
    held: dict[str, Any] = {"components": shape.has_components, "time": shape.has_time}
    if shape.window is not None:
        held["window"] = build_window_text(shape.window)
    return held


class _NetworkCaseLookup(_CaseLookup):
    def has_network(self) -> bool:
        return True

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return list(quantity.filters[0].values)


def test_a_lookup_without_a_network_skips_the_alignment_check() -> None:
    # Arrange
    parsed = parse_constraint('Link[carrier="a"].p_nom == Link[carrier="b"].p_nom')

    # Act
    shape = build_constraint_shape(parsed, _CaseLookup(), _PYPSA)
    with pytest.raises(ConstraintCheckError) as raised:
        build_constraint_shape(parsed, _NetworkCaseLookup(), _PYPSA)

    # Assert
    assert shape.has_components
    assert raised.value.message.startswith("The two sides share no component.")


@pytest.mark.parametrize("case", _load_derived_check_cases())
def test_each_shared_derived_check_case_gets_its_shape_or_its_refusal(
    case: dict[str, Any],
) -> None:
    # Arrange
    parsed = parse_derived_value(case["text"])

    # Act
    outcome: dict[str, dict[str, Any]]
    try:
        shape = build_derived_shape(parsed, _CaseLookup(), _PYPSA)
        outcome = {"shape": {"components": shape.has_components, "time": shape.has_time}}
    except ConstraintCheckError as raised:
        outcome = {
            "refusal": {"position": raised.position, "end": raised.end, "message": raised.message}
        }

    # Assert
    assert outcome == {key: case[key] for key in ("shape", "refusal") if key in case}


def test_the_shared_checks_name_the_framework_whose_measures_they_hold() -> None:
    # Act
    named = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["framework"]

    # Assert
    assert named == _PYPSA.name


def test_the_shared_measure_table_holds_the_facts_of_each_measure() -> None:
    # Arrange
    held = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["measures"]

    # Act
    provided = {
        measure.name: {"over_time": measure.is_over_time}
        | (
            {}
            if measure.component_types is None
            else {"component_types": sorted(measure.component_types)}
        )
        for measure in (*_PYPSA.measures, *list_built_ins(_PYPSA))
        if measure.is_per_component
    }

    # Assert
    assert held == provided
