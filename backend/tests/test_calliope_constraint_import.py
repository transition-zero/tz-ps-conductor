from __future__ import annotations

import json
import logging

import pandas as pd
import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import NetworkFileWarning

from tz_ps_conductor import Network

pytestmark = pytest.mark.usefixtures("registered_frameworks")

_CAP = {"name": "cap", "expression": "sum(TechNode.flow_cap) <= 5", "description": "Capped."}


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


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


def test_a_constraint_the_calliope_network_refuses_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    broken = {"name": "broken", "expression": "sum(Generator.p_nom) <= 5"}
    conductor = json.dumps({"constraints": [_CAP, broken]})

    # Act
    with caplog.at_level(logging.WARNING):
        imported = Network.import_network(CalliopeFramework(), _read_model(conductor))

    # Assert
    [warning] = _list_warnings(caplog)
    assert warning.location == "constraints.broken.expression"
    assert "Calliope has no quantity on `Generator`" in warning.message
    assert [constraint.name for constraint in imported.constraints] == ["cap"]


def test_a_derived_value_the_calliope_network_refuses_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    capacity = {"name": "capacity", "expression": "total_timestep_weight()"}
    broken = {"name": "broken", "expression": "Generator.p_nom"}
    conductor = json.dumps({"constraints": [], "derived_values": [capacity, broken]})

    # Act
    with caplog.at_level(logging.WARNING):
        imported = Network.import_network(CalliopeFramework(), _read_model(conductor))

    # Assert
    [warning] = _list_warnings(caplog)
    assert warning.location == "derived_values.broken.expression"
    assert [value.name for value in imported.derived_values] == ["capacity"]
