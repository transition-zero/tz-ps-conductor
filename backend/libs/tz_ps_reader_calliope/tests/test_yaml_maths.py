"""A model.yaml's maths, read through Calliope: what Global math holds, in what order."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd
import yaml
from tz_ps_calliope import CalliopeFramework
from tz_ps_reader_calliope.loader import load_calliope_model

_EXTRA_A = {"parameters": {"extra_a_factor": {"default": 1, "title": "Read by extra_a."}}}
_EXTRA_B = {"parameters": {"extra_b_factor": {"default": 2, "title": "Read by extra_b."}}}


def _write_model(directory: Path) -> Path:
    """One supply tech serving a demand over four hours, the demand read from a CSV beside
    the model, because Calliope builds no model without a time-varying input."""
    timesteps = pd.date_range("2005-01-01", periods=4, freq="h")
    demand = pd.DataFrame({"demand": [1.0, 2.0, 3.0, 4.0]}, index=timesteps)
    demand.index.name = "timesteps"
    demand.to_csv(directory / "demand.csv")
    (directory / "extra_a.yaml").write_text(yaml.safe_dump(_EXTRA_A), encoding="utf-8")
    (directory / "extra_b.yaml").write_text(yaml.safe_dump(_EXTRA_B), encoding="utf-8")
    definition: dict[str, Any] = {
        "config": {
            "init": {
                "name": "maths order",
                "calliope_version": "0.7.0",
                "extra_math": ["milp", "extra_a"],
                "math_paths": {"extra_a": "extra_a.yaml", "extra_b": "extra_b.yaml"},
            }
        },
        "data_definitions": {"bigM": 1e6},
        "techs": {
            "supply": {"base_tech": "supply", "carrier_out": "power", "flow_cap_max": 10},
            "demand": {"base_tech": "demand", "carrier_in": "power"},
        },
        "nodes": {"region1": {"techs": {"supply": None, "demand": None}}},
        "data_tables": {
            "demand": {
                "table": "demand.csv",
                "rows": "timesteps",
                "columns": "techs",
                "add_dims": {"inputs": "sink_use_equals", "nodes": "region1"},
            }
        },
    }
    path = directory / "model.yaml"
    path.write_text(yaml.safe_dump(definition, sort_keys=False), encoding="utf-8")
    return path


def test_custom_maths_follow_extra_math_order(tmp_path: Path) -> None:
    # Arrange
    path = _write_model(tmp_path)

    # Act
    model = CalliopeFramework().import_network(load_calliope_model(path))

    # Assert
    (held,) = [component for component in model.components if component.component_type == "Global"]
    math = yaml.safe_load(str(held.metadata["math"]))
    assert list(math) == ["milp", "extra_a"]
    assert math["milp"] is None
    assert math["extra_a"] == _EXTRA_A
    assert "extra_b" not in math
