from __future__ import annotations

import json
import logging

import pandas as pd
import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import CustomConstraint, NetworkFileWarning, NetworkModel

_CONSTRAINTS = "constraints"

_CAP = {"name": "cap", "expression": "sum(TechNode.flow_cap) <= 5", "description": "Capped."}
_FLOOR = {"name": "floor", "expression": "sum(TechNode.flow_cap) >= 1"}


def _read_model(conductor: object) -> ReadModel:
    """ccgt, a supply tech of power, at region1."""
    techs = pd.Index(["ccgt"], name="techs")
    carriers = pd.MultiIndex.from_tuples([("ccgt", "power")], names=["techs", "carriers"])
    return ReadModel(
        name="model",
        timesteps=pd.date_range("2005-01-01", periods=2, freq="h"),
        inputs={
            "base_tech": pd.Series(["supply"], index=techs),
            "carrier_out": pd.Series([True], index=carriers),
        },
        active_pairs=(("region1", "ccgt"),),
        settings={"mode": "base"},
        math={},
        custom_parameters=frozenset(),
        conductor=conductor,
    )


def _import(conductor: object) -> NetworkModel:
    return CalliopeFramework().import_network(_read_model(conductor))


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


def _build_text(constraints: object) -> str:
    return json.dumps({"constraints": constraints})


def test_an_import_reads_the_constraints_that_the_conductor_attribute_holds(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        imported = _import(_build_text([_CAP, _FLOOR]))

    assert imported.constraints == (
        CustomConstraint.model_validate(_CAP),
        CustomConstraint.model_validate(_FLOOR),
    )
    assert [warning.location for warning in _list_warnings(caplog)] == []


def test_an_import_of_a_file_without_the_conductor_attribute_holds_no_constraints(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        imported = _import(None)

    assert (imported.constraints, _list_warnings(caplog)) == ((), [])


@pytest.mark.parametrize(
    ("conductor", "location", "message"),
    [
        pytest.param("{constraints", "conductor", "not valid JSON", id="not JSON"),
        pytest.param(5, "conductor", "not valid JSON", id="not text"),
        pytest.param(json.dumps([_CAP]), "constraints", "must be an object", id="a list"),
        pytest.param(_build_text("cap"), "constraints", "must be a list", id="text constraints"),
        pytest.param(_build_text(None), "constraints", "must be a list", id="null constraints"),
    ],
)
def test_a_conductor_attribute_of_the_wrong_shape_is_one_reported_problem(
    caplog: pytest.LogCaptureFixture, conductor: object, location: str, message: str
) -> None:
    with caplog.at_level(logging.WARNING):
        imported = _import(conductor)

    [warning] = _list_warnings(caplog)
    assert (warning.location, message in warning.message) == (location, True), warning
    assert imported.constraints == ()


def test_an_import_keeps_a_constraint_whose_expression_the_network_refuses() -> None:
    """The caller of the import checks the expression, so the read keeps every constraint
    of the right shape. ``tests/test_calliope_constraint_import.py`` covers the removal."""
    broken = {"name": "broken", "expression": "sum(Generator.p_nom) <= 5"}

    imported = _import(_build_text([_CAP, broken]))

    assert [constraint.name for constraint in imported.constraints] == ["cap", "broken"]


def test_a_constraint_whose_name_another_holds_in_any_case_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        imported = _import(_build_text([_CAP, {**_FLOOR, "name": "CAP"}]))

    [warning] = _list_warnings(caplog)
    assert (warning.location, "repeats the name `CAP`" in warning.message) == ("constraints", True)
    assert [constraint.name for constraint in imported.constraints] == ["cap"]


_GAS_CAPACITY = {
    "name": "gas_capacity",
    "expression": "sum(TechNode.flow_cap)",
    "unit": "MW",
    "description": "How much the region can run.",
}
_PEAK_DEMAND = {"name": "peak_demand", "expression": "max(TechNode.flow_out)"}


def _build_block(**held: object) -> str:
    """The attribute as the writer writes it: `constraints` is always one of its keys, and
    an attribute without it is the constraint reader's own warning."""
    return json.dumps({_CONSTRAINTS: [], **held})


class TestTheDescription:
    def test_an_import_reads_the_description_the_attribute_holds(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(_build_block(description="A region, written and read back."))

        assert imported.description == "A region, written and read back."
        assert _list_warnings(caplog) == []

    @pytest.mark.parametrize(
        "conductor",
        [
            pytest.param(None, id="no attribute"),
            pytest.param("{constraints", id="not JSON"),
            pytest.param(json.dumps([_CAP]), id="not an object"),
            pytest.param(_build_block(constraints=[]), id="no description"),
        ],
    )
    def test_the_description_is_left_as_it_was(
        self, caplog: pytest.LogCaptureFixture, conductor: object
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(conductor)

        assert imported.description == ""
        assert [held for held in _list_warnings(caplog) if held.location == "description"] == []

    def test_a_description_the_model_refuses_is_reported_and_left_out(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(_build_block(description=7))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "left out" in warning.message) == ("description", True)
        assert imported.description == ""


class TestTheDerivedValues:
    def test_an_import_reads_the_derived_values_the_attribute_holds(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(_build_block(derived_values=[_GAS_CAPACITY, _PEAK_DEMAND]))

        assert [held.name for held in imported.derived_values] == ["gas_capacity", "peak_demand"]
        assert _list_warnings(caplog) == []

    @pytest.mark.parametrize(
        "conductor",
        [
            pytest.param(None, id="no attribute"),
            pytest.param("{constraints", id="not JSON"),
            pytest.param(json.dumps([_CAP]), id="not an object"),
            pytest.param(_build_block(constraints=[]), id="no derived values"),
        ],
    )
    def test_the_derived_values_are_left_as_they_were(
        self, caplog: pytest.LogCaptureFixture, conductor: object
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(conductor)

        assert imported.derived_values == ()
        assert [held for held in _list_warnings(caplog) if held.location == "derived_values"] == []

    @pytest.mark.parametrize("held", [{"name": "x"}, "gas_capacity", None])
    def test_a_derived_values_key_that_is_not_a_list_is_reported(
        self, caplog: pytest.LogCaptureFixture, held: object
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(_build_block(derived_values=held))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "must be a list" in warning.message) == ("derived_values", True)
        assert imported.derived_values == ()

    def test_a_malformed_derived_value_is_reported_and_the_rest_come_back(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING):
            imported = _import(
                _build_block(derived_values=[{"name": "no_expression"}, _PEAK_DEMAND])
            )

        [warning] = _list_warnings(caplog)
        assert (warning.location, "Derived value 1 was left out" in warning.message) == (
            "derived_values",
            True,
        )
        assert [held.name for held in imported.derived_values] == ["peak_demand"]

    def test_a_derived_value_whose_name_another_holds_in_any_case_is_reported_and_left_out(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        repeated = {**_PEAK_DEMAND, "name": "GAS_CAPACITY"}

        with caplog.at_level(logging.WARNING):
            imported = _import(_build_block(derived_values=[_GAS_CAPACITY, repeated]))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "repeats the name `GAS_CAPACITY`" in warning.message) == (
            "derived_values",
            True,
        )
        assert [held.name for held in imported.derived_values] == ["gas_capacity"]
