"""A port attribute stays series-capable when capability is resolved elsewhere.

The composer resolves capability through the framework before attaching a
parameter, and hands the resulting set to ``set_parameter``. That set cannot
name ``efficiency2``: the family is unbounded, so no enumerable set contains it.
A resolved set is therefore *incomplete* for an expandable type, not a denial -
and the component's own override has to keep a say.
"""

from __future__ import annotations

import pytest
from tz_ps_models.framework import resolve_series_fields
from tz_ps_models.parameter import Parameter
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models.link import Link


def _a_link_with_two_ports() -> Link:
    return Link.model_validate(
        {
            "name": "l1",
            "component_type": "Link",
            "bus0": "b0",
            "bus1": "b1",
            "bus2": "b2",
            "efficiency": 0.9,
            "efficiency2": 0.8,
        }
    )


def test_the_resolved_set_does_not_name_an_expanded_port() -> None:
    # The premise the rest of the module rests on: this is why a resolved set
    # cannot be treated as exhaustive for a multi-port type.
    link = _a_link_with_two_ports()

    resolved = resolve_series_fields(link, FRAMEWORK_NAME)

    assert "efficiency" in resolved
    assert "efficiency2" not in resolved


def test_a_port_series_attaches_when_capability_was_resolved_by_the_framework() -> None:
    # The composer's replace path: `set_parameter(parameter, capable=...)` with a
    # framework-resolved set. Checking that set alone rejects a legitimate
    # time-varying efficiency2, so the component's own answer has to count too.
    link = _a_link_with_two_ports()
    resolved = resolve_series_fields(link, FRAMEWORK_NAME)

    link.set_parameter(Parameter(attribute="efficiency2", values=(0.8, 0.7)), capable=resolved)

    assert link.get_parameter("efficiency2") is not None


def test_an_attribute_neither_side_allows_is_still_refused() -> None:
    # The union widens the answer for expandable ports only. An attribute that is
    # not a port and not in the resolved set stays refused, or the check would
    # have stopped meaning anything.
    link = _a_link_with_two_ports()
    resolved = resolve_series_fields(link, FRAMEWORK_NAME)

    with pytest.raises(ValueError, match="not series-capable"):
        link.set_parameter(
            Parameter(attribute="marginal_cost2x", values=(1.0, 2.0)), capable=resolved
        )
