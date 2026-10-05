"""What PyPSA 1.3.0 added, as the published contract presents it to a client.

Read off the committed contract rather than the projection, because what a
client may send is what the published file says, not what the generator would
say if it ran. Each component publishes three schemas - read, write and
merge-patch - and every one is asserted: a request body validates against the
write schema, so checking only the read schema would pass while every POST
rejected the attribute.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import pytest
import yaml

SPEC = Path(__file__).resolve().parents[2] / "contracts" / "openapi" / "components.gen.yaml"

MAINTENANCE = ("maintainable", "maintenance_duration", "maintenance_events", "maintenance_pu")


@lru_cache(maxsize=1)
def _schemas() -> dict[str, Any]:
    """Parsed once: every parametrized case below reads the same 150 KB file."""
    loaded: dict[str, Any] = yaml.safe_load(SPEC.read_text(encoding="utf-8"))
    return loaded


def _properties(schema: str) -> dict[str, Any]:
    properties: dict[str, Any] = _schemas()[schema]["properties"]
    return properties


# The contract publishes a read, a write and a merge-patch schema per component,
# and a request body validates against the write one. Asserting only the read
# schema would pass while every POST rejected the attribute.
VARIANTS = ("", "Input", "Update")


@pytest.mark.parametrize("variant", VARIANTS)
@pytest.mark.parametrize("component", ["Generator", "Link", "Process"])
@pytest.mark.parametrize("attribute", MAINTENANCE)
def test_the_contract_carries_the_maintenance_attributes(
    component: str, attribute: str, variant: str
) -> None:
    assert attribute in _properties(f"{component}{variant}")


@pytest.mark.parametrize("variant", VARIANTS)
@pytest.mark.parametrize("attribute", ["phase_shift_min", "phase_shift_max"])
def test_the_contract_carries_the_phase_shift_bounds(attribute: str, variant: str) -> None:
    assert attribute in _properties(f"Transformer{variant}")


@pytest.mark.parametrize("variant", VARIANTS)
def test_a_series_capable_attribute_is_still_published_as_a_single_number(variant: str) -> None:
    """A series is set through the parameter surface, not in a component body, so
    widening `phase_shift` to static-or-series does not widen its published type.
    The description is where the client is told a series is possible."""
    phase_shift = _properties(f"Transformer{variant}")["phase_shift"]
    # An Update schema also admits the null that clears the attribute in a merge patch.
    published = [
        option for option in phase_shift.get("oneOf", [phase_shift]) if option != {"type": "null"}
    ]

    assert [option["type"] for option in published] == ["number"]
    assert "a per-timestep series is set separately" in phase_shift["description"]
