"""Rebuild the committed Calliope NetCDF fixtures under tests/fixtures/calliope/.

Run by hand, not in CI, with Calliope installed (the backend's dev group pins it):

    uv run python ci_scripts/build_calliope_fixtures.py

The two shipped examples are written through ``calliope.examples`` and ``to_netcdf()``
without solving. Each small model is built to break one assumption of the import or the
export, as the test plan in docs/specs/2026-10-01-calliope-framework-design.md lists, and
is read through ``calliope.read_dict``.
Committing the files keeps Calliope out of every test that only reads one.

A model's content is reproducible; its bytes are not, because Calliope records when the
model was built. Run this when a fixture has to change, not to check it still works.
"""

from __future__ import annotations

import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import calliope
import pandas as pd

FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "calliope"

_TIMESTEPS = pd.date_range("2005-01-01", periods=4, freq="h")


def _per_cost(values: dict[str, float]) -> dict[str, Any]:
    return {"data": list(values.values()), "index": [[cost] for cost in values], "dims": "costs"}


def _build_two_region() -> dict[str, Any]:
    """Gas generation at region1 serving demand at both regions over one link."""
    return {
        "config": {
            "init": {"name": "two-region", "calliope_version": "0.7.0"},
            "build": {"ensure_feasibility": True},
        },
        "data_definitions": {
            "objective_cost_weights": _per_cost({"monetary": 1}),
            "bigM": 1e6,
            "cost_interest_rate": _per_cost({"monetary": 0.1}),
        },
        "techs": {
            "ccgt": {
                "base_tech": "supply",
                "carrier_out": "power",
                "flow_out_eff": 0.5,
                "flow_cap_max": 100,
                "lifetime": 25,
                "cost_flow_cap": _per_cost({"monetary": 750}),
                "cost_flow_out": _per_cost({"monetary": 0.02}),
            },
            "demand_power": {"base_tech": "demand", "carrier_in": "power"},
            "link": {
                "base_tech": "transmission",
                "carrier_in": "power",
                "carrier_out": "power",
                "link_from": "region1",
                "link_to": "region2",
                "flow_cap_max": 60,
                "lifetime": 25,
                "cost_flow_cap": _per_cost({"monetary": 10}),
            },
        },
        "nodes": {
            "region1": {"techs": {"ccgt": None, "demand_power": None}},
            "region2": {"techs": {"demand_power": None}},
        },
        "data_tables": {
            "demand": {
                "table": "demand",
                "rows": "timesteps",
                "columns": ["nodes", "techs"],
                "add_dims": {"inputs": "sink_use_equals"},
            }
        },
    }


def _build_demand() -> pd.DataFrame:
    columns = pd.MultiIndex.from_tuples(
        [("region1", "demand_power"), ("region2", "demand_power")], names=["nodes", "techs"]
    )
    return pd.DataFrame(
        [[30.0, 20.0], [35.0, 25.0], [40.0, 30.0], [30.0, 20.0]],
        index=pd.Index(_TIMESTEPS, name="timesteps"),
        columns=columns,
    )


def _read(definition: dict[str, Any], math: dict[str, str] | None = None) -> Any:
    """Custom maths files are written to a temporary directory passed as the definition
    path. Calliope takes a definition path's parent only when that file exists, so a
    model.yaml that was never written would be read as a directory."""
    with tempfile.TemporaryDirectory() as directory:
        for name, content in (math or {}).items():
            (Path(directory) / f"{name}.yaml").write_text(content, encoding="utf-8")
        return calliope.read_dict(
            definition,
            data_table_dfs={"demand": _build_demand()},
            definition_path=directory,
        )


def build_custom_default() -> Any:
    """Custom maths sets flow_out_eff's default to 0.25 and ccgt sets 1.0, the base
    default, so dropping a value equal to the base default would change the answer."""
    definition = _build_two_region()
    definition["config"]["init"]["extra_math"] = ["custom_default"]
    definition["config"]["init"]["math_paths"] = {"custom_default": "custom_default.yaml"}
    definition["techs"]["ccgt"]["flow_out_eff"] = 1.0
    return _read(
        definition, {"custom_default": "parameters:\n  flow_out_eff:\n    default: 0.25\n"}
    )


def build_shared_label() -> Any:
    """A carrier and a cost class both named co2."""
    definition = _build_two_region()
    definition["data_definitions"]["objective_cost_weights"] = _per_cost(
        {"monetary": 1, "co2": 0.1}
    )
    ccgt = definition["techs"]["ccgt"]
    ccgt["carrier_out"] = ["power", "co2"]
    ccgt["cost_flow_out"] = _per_cost({"monetary": 0.02, "co2": 0.4})
    definition["techs"]["co2_sink"] = {"base_tech": "demand", "carrier_in": "co2"}
    definition["nodes"]["region1"]["techs"]["co2_sink"] = None
    return _read(definition)


def build_varying_dimensions() -> Any:
    """flow_cap_max set over techs on ccgt and over techs and carriers on the link."""
    definition = _build_two_region()
    definition["techs"]["link"]["flow_cap_max"] = {"data": 60, "index": "power", "dims": "carriers"}
    return _read(definition)


def build_transmission_only_outputs() -> Any:
    """A link whose flows differ at its two ends once solved, through a loss."""
    definition = _build_two_region()
    definition["techs"]["link"]["flow_out_eff"] = 0.9
    return _read(definition)


def build_bad_label() -> Any:
    """A carrier named "power,hv", which Calliope accepts and Conductor cannot name."""
    definition = _build_two_region()
    for tech in definition["techs"].values():
        for flag in ("carrier_in", "carrier_out"):
            if tech.get(flag) == "power":
                tech[flag] = "power,hv"
    return _read(definition)


_BUILDERS: dict[str, Callable[[], Any]] = {
    "national_scale": calliope.examples.national_scale,
    "urban_scale": calliope.examples.urban_scale,
    "custom_default": build_custom_default,
    "shared_label": build_shared_label,
    "varying_dimensions": build_varying_dimensions,
    "transmission_only_outputs": build_transmission_only_outputs,
    "bad_label": build_bad_label,
}


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, build in _BUILDERS.items():
        path = FIXTURES / f"{name}.nc"
        path.unlink(missing_ok=True)
        build().to_netcdf(path)
        print(f"wrote {path.relative_to(FIXTURES.parents[2])}")


if __name__ == "__main__":
    main()
