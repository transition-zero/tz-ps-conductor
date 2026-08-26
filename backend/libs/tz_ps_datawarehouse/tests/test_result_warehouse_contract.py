"""The ResultWarehouse contract, exercised against every adapter that claims it.

A new backend joins via the `result_warehouse` fixture's params, not by copying
assertions.
"""

from __future__ import annotations

import math

import pytest
from tz_ps_datawarehouse import ResultWarehouse, UnknownResultError
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    ComponentKey,
    Parameter,
    RecordResult,
    RunAttribute,
    RunId,
    RunResult,
    UnknownAttributeError,
)
from tz_ps_models.parameter import ValueKind

RUN = RunId("run-1")
GAS = ComponentKey(name="gas", component_type="Generator")
COAL = ComponentKey(name="coal", component_type="Generator")


def _results() -> RunResult:
    return RunResult(
        framework_name="pypsa",
        timesteps=("now", "later", "later still"),
        attributes=(
            RunAttribute(name=OBJECTIVE, value=1500.0),
            RunAttribute(name=SOLVE_TIME, value=0.25),
        ),
        result_parameters={
            GAS: (
                Parameter(attribute="p", values=(30.0, 20.0, 10.0)),
                Parameter(attribute="mu_upper", values=(1.0, 2.0, 3.0)),
            ),
            COAL: (Parameter(attribute="p", values=(0.0, 5.0, 15.0)),),
        },
    )


def _stored(warehouse: ResultWarehouse, results: RunResult | None = None) -> RunId:
    warehouse.put(RUN, results or _results())
    return RUN


def test_everything_a_run_produced_survives_a_round_trip(result_warehouse: ResultWarehouse) -> None:
    assert result_warehouse.get(_stored(result_warehouse)) == _results()


def test_a_first_write_is_applied(result_warehouse: ResultWarehouse) -> None:
    assert result_warehouse.put(RUN, _results()) is RecordResult.APPLIED


def test_a_redelivered_write_is_a_duplicate_and_the_first_stands(
    result_warehouse: ResultWarehouse,
) -> None:
    """A completion event can arrive twice; the second is not a fault."""
    result_warehouse.put(RUN, _results())
    later = _results().model_copy(update={"attributes": ()})

    assert result_warehouse.put(RUN, later) is RecordResult.DUPLICATE
    assert result_warehouse.get(RUN) == _results()


def test_get_raises_for_a_run_with_no_results(result_warehouse: ResultWarehouse) -> None:
    with pytest.raises(UnknownResultError):
        result_warehouse.get(RunId("nope"))


def test_exists_answers_without_raising(result_warehouse: ResultWarehouse) -> None:
    assert result_warehouse.exists(_stored(result_warehouse))
    assert not result_warehouse.exists(RunId("nope"))


def test_one_attribute_reads_back_by_name(result_warehouse: ResultWarehouse) -> None:
    assert result_warehouse.attribute(_stored(result_warehouse), OBJECTIVE) == 1500.0


def test_an_attribute_the_run_did_not_produce_raises(result_warehouse: ResultWarehouse) -> None:
    with pytest.raises(UnknownAttributeError):
        result_warehouse.attribute(_stored(result_warehouse), "termination_condition")


def test_an_attribute_of_a_run_with_no_results_raises(result_warehouse: ResultWarehouse) -> None:
    with pytest.raises(UnknownResultError):
        result_warehouse.attribute(RunId("nope"), OBJECTIVE)


def test_the_timesteps_read_back(result_warehouse: ResultWarehouse) -> None:
    assert result_warehouse.timesteps(_stored(result_warehouse)) == ("now", "later", "later still")


def test_every_component_that_reported_a_value_reads_back(
    result_warehouse: ResultWarehouse,
) -> None:
    stored = result_warehouse.get(_stored(result_warehouse))

    assert set(stored.result_parameters) == {GAS, COAL}
    assert [each.attribute for each in stored.result_parameters[GAS]] == ["mu_upper", "p"]


def _at_coordinates() -> RunResult:
    return RunResult(
        framework_name="osemosys",
        timesteps=("2030",),
        result_parameters={
            GAS: (
                Parameter(
                    attribute="p",
                    coordinates=(("region", "north"), ("season", "winter")),
                    values=(11.0,),
                ),
                Parameter(attribute="p", coordinates=(("region", "south"),), values=(22.0,)),
            )
        },
    )


def test_two_parameters_of_one_attribute_keep_the_coordinates_that_tell_them_apart(
    result_warehouse: ResultWarehouse,
) -> None:
    stored = result_warehouse.get(_stored(result_warehouse, _at_coordinates()))

    assert [(each.coordinates, each.values) for each in stored.result_parameters[GAS]] == [
        ((("region", "north"), ("season", "winter")), (11.0,)),
        ((("region", "south"),), (22.0,)),
    ]


def _non_finite() -> RunResult:
    return RunResult(
        framework_name="pypsa",
        timesteps=("now", "later", "later still"),
        attributes=(RunAttribute(name=OBJECTIVE, value="Infinity"),),
        result_parameters={GAS: (Parameter(attribute="p", values=("NaN", "-Infinity", 1.0)),)},
    )


def test_a_non_finite_attribute_survives_a_round_trip(result_warehouse: ResultWarehouse) -> None:
    assert (
        result_warehouse.attribute(_stored(result_warehouse, _non_finite()), OBJECTIVE)
        == "Infinity"
    )


def test_a_non_finite_value_survives_a_round_trip(result_warehouse: ResultWarehouse) -> None:
    stored = result_warehouse.get(_stored(result_warehouse, _non_finite()))

    assert stored.result_parameters[GAS][0].values == ("NaN", "-Infinity", 1.0)


def test_a_constant_keeps_its_kind(result_warehouse: ResultWarehouse) -> None:
    """A solve of a network declaring no timesteps reports a value with no time axis,
    which must not read back as a one-timestep series."""
    results = RunResult(
        framework_name="pypsa",
        result_parameters={
            GAS: (Parameter(attribute="p", value_kind=ValueKind.CONSTANT, values=(30.0,)),)
        },
    )

    stored = result_warehouse.get(_stored(result_warehouse, results))

    assert stored.result_parameters[GAS][0].value_kind is ValueKind.CONSTANT


def test_a_run_that_produced_nothing_still_reads_back(result_warehouse: ResultWarehouse) -> None:
    empty = RunResult(framework_name="pypsa")

    assert result_warehouse.get(_stored(result_warehouse, empty)) == empty


def test_infinity_is_not_confused_with_a_large_number(result_warehouse: ResultWarehouse) -> None:
    stored = result_warehouse.get(_stored(result_warehouse, _non_finite()))

    values = stored.result_parameters[GAS][0].values
    assert values[0] == "NaN" and not isinstance(values[0], float)
    assert not any(isinstance(each, float) and math.isnan(each) for each in values)
