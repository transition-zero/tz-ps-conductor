from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from tz_ps_expressions import ConstraintSyntaxError, parse_constraint

CASES = Path(__file__).resolve().parents[4] / "contracts" / "grammar" / "cases.json"


def _load_constraint_cases() -> list[Any]:
    cases = json.loads(CASES.read_text(encoding="utf-8"))["constraints"]
    return [pytest.param(case, id=case["text"]) for case in cases]


@pytest.mark.parametrize("case", _load_constraint_cases())
def test_each_shared_case_gets_its_verdict_position_and_message(case: dict[str, Any]) -> None:
    # Act
    try:
        parse_constraint(case["text"])
        refusal = None
    except ConstraintSyntaxError as raised:
        refusal = {"position": raised.position, "message": raised.message}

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
