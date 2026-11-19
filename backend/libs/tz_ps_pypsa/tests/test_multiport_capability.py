"""A port attribute stays series-capable when capability is resolved elsewhere.

The conductor resolves capability through the framework before attaching a
parameter, and hands the resulting set to ``set_parameter``. That set cannot
name ``efficiency2``: the family is unbounded, so no enumerable set contains it.
A resolved set is therefore *incomplete* for an expandable type, not a denial -
and the component's own override has to keep a say.
"""

from __future__ import annotations

from tz_ps_models.framework import get_series_fields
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

    resolved = get_series_fields(link, FRAMEWORK_NAME)

    assert "efficiency" in resolved
    assert "efficiency2" not in resolved
