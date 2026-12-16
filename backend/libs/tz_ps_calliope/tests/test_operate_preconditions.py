from __future__ import annotations

from typing import Any

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.methods import FIXED_CAPACITIES
from tz_ps_models import NetworkModel


def _build_supply(at_global: dict[str, float], after: dict[str, float]) -> NetworkModel:
    """A gas plant whose TechNode holds its source capacity fixed, and whose flow capacity
    the Global bounds. A Global's body holds its values in no set order, so ``after`` goes
    in as parameters, which are read after the body."""
    return NetworkModel.model_validate(
        {
            "name": "supply",
            "framework_name": "calliope",
            "timesteps": ["2005-01-01 00:00", "2005-01-01 01:00"],
            "components": [
                {"component_type": "Global", "name": "global", **at_global},
                {"component_type": "Node", "name": "region1"},
                {
                    "component_type": "Tech",
                    "name": "ccgt",
                    "base_tech": "supply",
                    "carrier_out[carriers=power]": True,
                },
                {
                    "component_type": "TechNode",
                    "name": "ccgt@region1",
                    "tech": "ccgt",
                    "node": "region1",
                    "source_cap_min": 30.0,
                    "source_cap_max": 30.0,
                },
            ],
            "parameters": [_constant(attribute, value) for attribute, value in after.items()],
        }
    )


def _constant(attribute: str, value: float) -> dict[str, Any]:
    return {
        "component_type": "Global",
        "component_name": "global",
        "attribute": attribute,
        "value_kind": "constant",
        "values": [value],
    }


@pytest.mark.parametrize(
    ("at_global", "after", "is_fixed"),
    [
        ({"flow_cap_min": 20.0, "flow_cap_max": 20.0}, {}, True),
        (
            {"flow_cap_min": 20.0, "flow_cap_max": 20.0},
            {"flow_cap_max[carriers=power]": 500.0},
            False,
        ),
        (
            {"flow_cap_min": 20.0, "flow_cap_max[carriers=power]": 500.0},
            {"flow_cap_max": 20.0},
            False,
        ),
    ],
    ids=["one-spelling", "scalar-read-first", "indexed-read-first"],
)
def test_a_capacity_is_fixed_only_where_every_spelling_of_its_bound_agrees(
    at_global: dict[str, float], after: dict[str, float], is_fixed: bool
) -> None:
    # Act
    met = CalliopeFramework().is_precondition_met(FIXED_CAPACITIES, _build_supply(at_global, after))

    # Assert
    assert met is is_fixed
