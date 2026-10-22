"""import_network turns a ReadModel into components.

These tests build the ReadModel by hand: reading a fixture needs the reader,
which depends on this package. Each ReadModel holds the parts the reader produces from
the fixture the scenario names; the files themselves are read end to end by the reader's
tests and the round trip.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np
import pandas as pd
import pytest
import yaml
from pydantic import ValidationError
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.component import ComponentKey
from tz_ps_models.values import MetadataValue

_TIMESTEPS = pd.date_range("2005-01-01", periods=2, freq="h")
_ACTIVE = (("region1", "ccgt"), ("region2", "ccgt"))


def _over(dimensions: Sequence[str], values: Mapping[tuple[Any, ...], Any]) -> pd.Series:
    index = pd.MultiIndex.from_tuples(list(values), names=list(dimensions))
    return pd.Series(list(values.values()), index=index)


def _per_tech(values: Mapping[str, Any]) -> pd.Series:
    return pd.Series(values, index=pd.Index(list(values), name="techs"))


def _read_model(
    inputs: Mapping[str, pd.Series],
    *,
    active_pairs: tuple[tuple[str, str], ...] = _ACTIVE,
    settings: Mapping[str, MetadataValue] | None = None,
    math: Mapping[str, Mapping[str, Any] | None] | None = None,
    custom_parameters: frozenset[str] = frozenset(),
) -> ReadModel:
    techs = sorted({tech for _, tech in active_pairs})
    base_tech = {"base_tech": _per_tech(dict.fromkeys(techs, "supply"))}
    return ReadModel(
        name="model",
        timesteps=_TIMESTEPS,
        inputs={**base_tech, **inputs},
        active_pairs=active_pairs,
        settings=settings or {"mode": "base"},
        math=math or {},
        custom_parameters=custom_parameters,
    )


def _import(read: ReadModel) -> NetworkModel:
    return CalliopeFramework().import_network(read)


def test_an_import_takes_the_requested_name_over_the_source_name() -> None:
    read = _read_model({})

    assert CalliopeFramework().import_network(read, name="requested").name == "requested"
    assert CalliopeFramework().import_network(read).name == "model"


def _find(model: NetworkModel, component_type: str, name: str) -> ComponentModel:
    found = model.find_component(ComponentKey(name=name, component_type=component_type))
    assert found is not None, f"no {component_type} {name!r}"
    return found


def _holders(model: NetworkModel, attribute: str) -> dict[str, MetadataValue]:
    return {
        f"{component.component_type} {component.name}": component.metadata[attribute]
        for component in model.components
        if attribute in component.metadata
    }


@pytest.mark.parametrize(
    ("region1", "region2", "where"),
    [
        (100.0, 100.0, {"Tech ccgt": 100.0}),
        (100.0, None, {"TechNode ccgt@region1": 100.0}),
        (
            100.0,
            100.0000001,
            {"TechNode ccgt@region1": 100.0, "TechNode ccgt@region2": 100.0000001},
        ),
        (float("inf"), float("inf"), {"Tech ccgt": float("inf")}),
    ],
    ids=["equal", "unset-at-one", "not-exactly-equal", "both-infinite"],
)
def test_lifting_uses_exact_equality(
    region1: float, region2: float | None, where: dict[str, MetadataValue]
) -> None:
    # Arrange
    held: dict[tuple[Any, ...], Any] = {("region1", "ccgt"): region1}
    if region2 is not None:
        held[("region2", "ccgt")] = region2
    read = _read_model({"flow_cap_max": _over(("nodes", "techs"), held)})

    # Act
    model = _import(read)

    # Assert
    assert _holders(model, "flow_cap_max") == where


def test_a_carrier_and_a_cost_class_may_share_a_name() -> None:
    # shared_label.nc: carrier "co2" and cost class "co2".
    read = _read_model(
        {
            "carrier_out": _over(
                ("nodes", "techs", "carriers"),
                {
                    ("region1", "ccgt", "co2"): True,
                    ("region2", "ccgt", "co2"): True,
                },
            ),
            "cost_flow_cap": _over(("costs", "techs"), {("co2", "ccgt"): 5.0}),
            "objective_cost_weights": pd.Series([1.0], index=pd.Index(["co2"], name="costs")),
        }
    )

    model = _import(read)

    tech = _find(model, "Tech", "ccgt")
    assert tech.metadata["carrier_out[carriers=co2]"] is True
    assert tech.metadata["cost_flow_cap[costs=co2]"] == 5.0
    assert _find(model, "Global", "global").metadata["objective_cost_weights[costs=co2]"] == 1.0


def _custom_default() -> ReadModel:
    # custom_default.nc: custom maths sets flow_out_eff's default to 0.25, and "ccgt"
    # sets flow_out_eff 1.0, the base default. Carrier flags as the reader casts them.
    flags = {
        (node, tech, carrier): carrier == "power"
        for node, tech in (("region1", "ccgt"), ("region2", "ccgt"), ("region1", "demand"))
        for carrier in ("gas", "power")
    }
    return _read_model(
        {
            "flow_out_eff": _per_tech({"ccgt": 1.0}),
            "carrier_out": _over(("nodes", "techs", "carriers"), flags),
            "carrier_in": _over(
                ("nodes", "techs", "carriers"), {key: not value for key, value in flags.items()}
            ),
        },
        active_pairs=(("region1", "ccgt"), ("region1", "demand"), ("region2", "ccgt")),
        math={"custom": {"parameters": {"flow_out_eff": {"default": 0.25}}}},
    )


def test_an_explicit_value_equal_to_the_base_default_is_kept() -> None:
    model = _import(_custom_default())

    assert _find(model, "Tech", "ccgt").metadata["flow_out_eff"] == 1.0


def test_boolean_lookups_import_as_booleans() -> None:
    model = _import(_custom_default())

    flags = {
        f"{component.name}.{attribute}": value
        for component in model.components
        for attribute, value in component.metadata.items()
        if attribute.startswith(("carrier_in", "carrier_out"))
    }
    assert flags == {
        "ccgt.carrier_in[carriers=gas]": True,
        "ccgt.carrier_in[carriers=power]": False,
        "ccgt.carrier_out[carriers=gas]": False,
        "ccgt.carrier_out[carriers=power]": True,
        "demand.carrier_in[carriers=gas]": True,
        "demand.carrier_in[carriers=power]": False,
        "demand.carrier_out[carriers=gas]": False,
        "demand.carrier_out[carriers=power]": True,
    }
    assert all(type(value) is bool for value in flags.values())


def test_settings_are_placed_by_the_settings_table() -> None:
    # national_scale: config.init.name, config.build.ensure_feasibility true, and the
    # tech free text the file carries.
    read = _read_model(
        {
            "name": _per_tech({"ccgt": "Combined cycle gas turbine"}),
            "color": _per_tech({"ccgt": "#E37A72"}),
        },
        settings={"mode": "base", "ensure_feasibility": True, "objective": "min_cost"},
    )
    read = ReadModel(**{**read.__dict__, "name": "National-scale example model"})

    model = _import(read)

    assert model.name == "National-scale example model"
    assert _find(model, "Global", "global").metadata == {
        "mode": "base",
        "ensure_feasibility": True,
        "objective": "min_cost",
    }
    held = {attribute for component in model.components for attribute in component.metadata}
    assert held.isdisjoint({"calliope_version", "subset", "distance_unit", "name", "color"})
    assert _find(model, "Tech", "ccgt").unmapped == {
        "name": "Combined cycle gas turbine",
        "color": "#E37A72",
    }


def test_a_value_over_timesteps_is_a_series_on_its_component() -> None:
    read = _read_model(
        {
            "source_use_max": _over(
                ("timesteps", "nodes", "techs"),
                {
                    (_TIMESTEPS[0], "region1", "ccgt"): 1.0,
                    (_TIMESTEPS[1], "region1", "ccgt"): 2.0,
                    (_TIMESTEPS[1], "region2", "ccgt"): 3.0,
                },
            )
        }
    )

    model = _import(read)

    region1 = _find(model, "TechNode", "ccgt@region1").find_value("source_use_max")
    region2 = _find(model, "TechNode", "ccgt@region2").find_value("source_use_max")
    np.testing.assert_array_equal(region1, [1.0, 2.0])
    np.testing.assert_array_equal(region2, [math.nan, 3.0])
    assert model.timesteps == ("2005-01-01T00:00:00", "2005-01-01T01:00:00")


def test_a_series_with_a_gap_that_every_node_holds_alike_goes_on_the_tech() -> None:
    read = _read_model(
        {
            "source_use_max": _over(
                ("timesteps", "nodes", "techs"),
                {
                    (_TIMESTEPS[1], "region1", "ccgt"): 2.0,
                    (_TIMESTEPS[1], "region2", "ccgt"): 2.0,
                },
            )
        }
    )

    model = _import(read)

    np.testing.assert_array_equal(
        _find(model, "Tech", "ccgt").find_value("source_use_max"), [math.nan, 2.0]
    )
    assert _find(model, "TechNode", "ccgt@region1").find_value("source_use_max") is None


def test_a_series_holding_text_is_refused_by_the_float_array_check() -> None:
    read = _read_model(
        {
            "source_use_max": _over(
                ("timesteps", "techs"),
                {(_TIMESTEPS[0], "ccgt"): 1.0, (_TIMESTEPS[1], "ccgt"): "invalid"},
            )
        }
    )

    with pytest.raises(ValidationError, match="invalid"):
        _import(read)


def test_a_nan_that_every_node_holds_goes_on_the_tech() -> None:
    read = _read_model(
        {
            "flow_cap_max": _over(
                ("nodes", "techs"),
                {("region1", "ccgt"): math.nan, ("region2", "ccgt"): math.nan},
            )
        }
    )

    model = _import(read)

    held = _find(model, "Tech", "ccgt").metadata["flow_cap_max"]
    assert isinstance(held, float) and math.isnan(held)
    assert "flow_cap_max" not in _find(model, "TechNode", "ccgt@region1").metadata


def test_a_transmission_value_that_differs_between_its_nodes_is_refused() -> None:
    read = _read_model(
        {
            "base_tech": _per_tech({"link": "transmission"}),
            "flow_cap_max": _over(
                ("nodes", "techs"), {("region1", "link"): 1.0, ("region2", "link"): 2.0}
            ),
        },
        active_pairs=(("region1", "link"), ("region2", "link")),
    )

    with pytest.raises(ValueError, match="'flow_cap_max' differs between the nodes of tech"):
        _import(read)


def test_a_transmission_tech_has_no_tech_node() -> None:
    read = _read_model(
        {
            "base_tech": _per_tech({"ccgt": "supply", "link": "transmission"}),
            "link_from": _per_tech({"link": "region1"}),
            "link_to": _per_tech({"link": "region2"}),
        },
        active_pairs=(("region1", "ccgt"), ("region1", "link"), ("region2", "link")),
    )

    model = _import(read)

    assert sorted(f"{c.component_type} {c.name}" for c in model.components) == [
        "Global global",
        "Node region1",
        "Node region2",
        "Tech ccgt",
        "Tech link",
        "TechNode ccgt@region1",
    ]
    model.validate_values()


@pytest.mark.parametrize("tech", ["@heat", "heat@high"])
def test_a_tech_node_keeps_the_tech_and_node_of_a_name_holding_at(tech: str) -> None:
    read = _read_model({}, active_pairs=(("north", tech),))

    model = _import(read)

    tech_node = _find(model, "TechNode", f"{tech}@north")
    assert (tech_node.metadata["tech"], tech_node.metadata["node"]) == (tech, "north")
    model.validate_values()


def test_custom_maths_is_dumped_into_global_math_in_order() -> None:
    read = _read_model(
        {"heat_to_power_ratio": _per_tech({"ccgt": 0.8})},
        math={"additional_math": {"parameters": {"heat_to_power_ratio": {"default": 1}}}},
        custom_parameters=frozenset({"heat_to_power_ratio"}),
    )

    model = _import(read)

    held = _find(model, "Global", "global").metadata["math"]
    assert isinstance(held, str)
    assert yaml.safe_load(held) == {
        "additional_math": {"parameters": {"heat_to_power_ratio": {"default": 1}}}
    }
    assert _find(model, "Tech", "ccgt").unmapped == {"heat_to_power_ratio": 0.8}
