from __future__ import annotations

import json
from typing import Any

import pytest
from tz_ps_expressions import (
    ConstraintCheckError,
    Quantity,
    Selection,
    build_derived_shape,
    parse_derived_value,
)
from tz_ps_expressions import _functions as functions
from tz_ps_expressions.measures import (
    BUILT_INS,
    MEASURES,
    RUN_LEVEL_BUILT_INS,
)
from tz_ps_testing.paths import REPOSITORY

TABLE = REPOSITORY / "contracts" / "grammar" / "functions.json"
LANGUAGE_FUNCTIONS = {
    "sum",
    "mean",
    "min",
    "max",
    "count",
    "abs",
    "where",
    "total_timestep_weight",
    "objective",
}


class _Lookup:
    def find_attribute(self, component_type: str, attribute: str) -> None:
        return None

    def has_network(self) -> bool:
        return False

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return []


def _refusal_of(text: str) -> str:
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value(text), _Lookup(), "pypsa")
    return raised.value.message


def test_the_table_names_each_language_function_and_no_other() -> None:
    # Act
    table = json.loads(TABLE.read_text(encoding="utf-8"))

    # Assert
    assert set(table["functions"]) == LANGUAGE_FUNCTIONS


def test_the_table_lists_as_results_every_measure_and_built_in_but_total_timestep_weight() -> None:
    # Arrange
    named = [measure.name for measure in (*MEASURES, *BUILT_INS, *RUN_LEVEL_BUILT_INS)]
    named.remove("total_timestep_weight")

    # Act
    results = json.loads(TABLE.read_text(encoding="utf-8"))["results"]

    # Assert
    assert sorted(results) == sorted(named)


@pytest.mark.parametrize("name", sorted(LANGUAGE_FUNCTIONS))
def test_each_function_in_the_table_has_a_refusal_for_a_call_with_too_many_arguments(
    name: str,
) -> None:
    # Arrange
    signature = functions.find_function(name)
    assert signature is not None
    text = f"{name}({', '.join(['1'] * (signature.max_arguments + 1))})"

    # Act
    message = _refusal_of(text)

    # Assert
    assert message in {
        f"`{name}` takes one value.",
        f"`{name}` takes nothing.",
        "`where` takes a condition and one or two values.",
    }


def test_changing_a_functions_arguments_in_the_table_changes_its_arity_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    assert _refusal_of("total_timestep_weight(1)") == "`total_timestep_weight` takes nothing."
    table: dict[str, Any] = json.loads(TABLE.read_text(encoding="utf-8"))
    table["functions"]["total_timestep_weight"]["arguments"] = ["value"]
    monkeypatch.setattr(functions, "_load_table", lambda: table)

    # Act
    message = _refusal_of("total_timestep_weight()")

    # Assert
    assert message == "`total_timestep_weight` takes one value."


def test_hours_is_refused_as_an_unknown_function() -> None:
    # Act
    message = _refusal_of("objective() / hours()")

    # Assert
    assert message == "There is no function `hours`."
