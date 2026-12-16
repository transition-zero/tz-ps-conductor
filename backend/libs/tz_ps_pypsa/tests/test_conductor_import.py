"""What `meta["conductor"]` gives back beside the constraints: the network's description
and its derived values."""

from __future__ import annotations

import logging
from typing import Any

import pytest
from tz_ps_models import DerivedValue, NetworkFileWarning, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.conductor_import import import_derived_values, import_description

_GAS_CAPACITY = {
    "name": "gas_capacity",
    "expression": "sum(Generator.p_nom)",
    "unit": "MW",
    "description": "How much gas the island can run.",
}
_PEAK_DEMAND = {
    "name": "peak_demand",
    "expression": "max(Load.p_set)",
    "unit": "",
    "description": "",
}


def _build_model() -> NetworkModel:
    return NetworkModel(name="island", framework_name=FRAMEWORK_NAME)


def _build_meta(**held: Any) -> dict[str, Any]:
    return {"conductor": held}


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


class TestTheDescription:
    def test_an_import_reads_the_description_the_conductor_block_holds(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_description(model, _build_meta(description="An island grid."))

        assert model.description == "An island grid."
        assert _list_warnings(caplog) == []

    @pytest.mark.parametrize(
        ("case", "meta"),
        [
            ("no meta", None),
            ("no conductor block", {"other": {}}),
            ("a conductor block that is not an object", {"conductor": ["cap"]}),
            ("a conductor block holding no description", _build_meta(constraints=[])),
        ],
    )
    def test_the_description_is_left_as_it_was_and_nothing_is_reported(
        self, caplog: pytest.LogCaptureFixture, case: str, meta: Any
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_description(model, meta)

        assert (model.description, _list_warnings(caplog)) == ("", [])

    def test_a_description_the_model_refuses_is_reported_and_left_out(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_description(model, _build_meta(description=7))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "left out" in warning.message) == ("description", True)
        assert model.description == ""


class TestTheDerivedValues:
    def test_an_import_reads_the_derived_values_the_conductor_block_holds(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_derived_values(model, _build_meta(derived_values=[_GAS_CAPACITY, _PEAK_DEMAND]))

        assert model.derived_values == (
            DerivedValue.model_validate(_GAS_CAPACITY),
            DerivedValue.model_validate(_PEAK_DEMAND),
        )
        assert _list_warnings(caplog) == []

    @pytest.mark.parametrize(
        ("case", "meta"),
        [
            ("no meta", None),
            ("no conductor block", {"other": {}}),
            ("a conductor block that is not an object", {"conductor": ["cap"]}),
            ("a conductor block holding no derived values", _build_meta(constraints=[])),
        ],
    )
    def test_the_derived_values_are_left_as_they_were_and_nothing_is_reported(
        self, caplog: pytest.LogCaptureFixture, case: str, meta: Any
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_derived_values(model, meta)

        assert (model.derived_values, _list_warnings(caplog)) == ((), [])

    @pytest.mark.parametrize("held", [{"name": "x"}, "gas_capacity", None])
    def test_a_derived_values_key_that_is_not_a_list_is_reported(
        self, caplog: pytest.LogCaptureFixture, held: Any
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_derived_values(model, _build_meta(derived_values=held))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "must be a list" in warning.message) == ("derived_values", True)
        assert model.derived_values == ()

    def test_a_malformed_derived_value_is_reported_and_the_rest_come_back(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        model = _build_model()

        with caplog.at_level(logging.WARNING):
            import_derived_values(
                model, _build_meta(derived_values=[{"name": "no_expression"}, _GAS_CAPACITY])
            )

        [warning] = _list_warnings(caplog)
        assert (warning.location, "Derived value 1 was left out" in warning.message) == (
            "derived_values",
            True,
        )
        assert [held.name for held in model.derived_values] == ["gas_capacity"]

    def test_a_derived_value_whose_name_another_holds_in_any_case_is_reported_and_left_out(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        model = _build_model()
        repeated = {**_PEAK_DEMAND, "name": "GAS_CAPACITY"}

        with caplog.at_level(logging.WARNING):
            import_derived_values(model, _build_meta(derived_values=[_GAS_CAPACITY, repeated]))

        [warning] = _list_warnings(caplog)
        assert (warning.location, "repeats the name `GAS_CAPACITY`" in warning.message) == (
            "derived_values",
            True,
        )
        assert [held.name for held in model.derived_values] == ["gas_capacity"]
