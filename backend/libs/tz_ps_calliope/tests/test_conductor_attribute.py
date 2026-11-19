from __future__ import annotations

import json
import logging

import pandas as pd
import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import CustomConstraint, NetworkFileWarning, NetworkModel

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


def test_a_constraint_the_network_refuses_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    broken = {"name": "broken", "expression": "sum(Generator.p_nom) <= 5"}

    with caplog.at_level(logging.WARNING):
        imported = _import(_build_text([_CAP, broken]))

    [warning] = _list_warnings(caplog)
    assert warning.location == "constraints.broken.expression"
    assert "Calliope has no quantity on `Generator`" in warning.message
    assert [constraint.name for constraint in imported.constraints] == ["cap"]


def test_a_constraint_whose_name_another_holds_in_any_case_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        imported = _import(_build_text([_CAP, {**_FLOOR, "name": "CAP"}]))

    [warning] = _list_warnings(caplog)
    assert (warning.location, "repeats the name `CAP`" in warning.message) == ("constraints", True)
    assert [constraint.name for constraint in imported.constraints] == ["cap"]
