from __future__ import annotations

from typing import Any

import pandas as pd
import xarray as xr
from tz_ps_calliope import CalliopeFramework
from tz_ps_models.component import ComponentKey
from tz_ps_reader_calliope.loader import load_calliope_model


def _with_aware_timesteps(inputs: xr.Dataset) -> xr.Dataset:
    # xarray decodes a CF time coordinate as naive, so the offset is carried as text.
    aware = pd.date_range(
        "2005-01-01T01:00", periods=inputs.sizes["timesteps"], freq="h", tz="+01:00"
    )
    return inputs.assign_coords(timesteps=[timestep.isoformat() for timestep in aware])


def test_an_aware_index_is_stored_as_naive_utc(rewrite_calliope_file: Any) -> None:
    # Arrange
    path = rewrite_calliope_file("national_scale.nc", inputs=_with_aware_timesteps)

    # Act
    read = load_calliope_model(path)
    model = CalliopeFramework().import_network(read)

    # Assert
    assert read.timesteps.tz is None
    assert model.timesteps[0] == "2005-01-01 00:00:00"
    demand = model.find_component(
        ComponentKey(name="demand_power@region1", component_type="TechNode")
    )
    assert demand is not None
    assert demand.find_value("sink_use_equals") is not None
