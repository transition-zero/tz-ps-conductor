"""The registry carries PyPSA's port-expansion rule, and it matches PyPSA.

PyPSA grows extra ports per network instance - `bus2`, `efficiency2` - from a rule
in code rather than a row in `component_attrs`. The registry generator only reads
those CSVs, so the rule has to be declared alongside it. These tests are what stop
the declaration drifting from what PyPSA actually does.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

REGISTRY = (
    Path(__file__).resolve().parents[1]
    / "libs"
    / "tz_ps_pypsa"
    / "src"
    / "tz_ps_pypsa"
    / "registry"
    / "pypsa.gen.json"
)


@pytest.fixture(scope="module")
def components() -> dict[str, Any]:
    registry: dict[str, Any] = json.loads(REGISTRY.read_text(encoding="utf-8"))
    loaded: dict[str, Any] = registry["components"]
    return loaded


def _expansion(components: dict[str, Any], name: str) -> dict[str, Any]:
    declared: dict[str, Any] | None = components[name].get("port_expansion")
    assert declared is not None, f"{name} declares no port_expansion"
    return declared


def _base_of(expansion: dict[str, Any], family: str) -> str:
    base: str = next(f["base"] for f in expansion["families"] if f["name"] == family)
    return base


# MPX-A1
def test_a_multi_port_component_declares_its_expansion_rule(components: dict[str, Any]) -> None:
    expansion = _expansion(components, "Link")

    assert {f["name"] for f in expansion["families"]} == {
        "bus",
        "efficiency",
        "delay",
        "cyclic_delay",
        "p",
    }
    assert expansion["min_port"] == 2
    # p is the per-port power series the solver writes back, so the input
    # projections skip it exactly as they skip p0 and p1.
    assert {f["name"]: f["input"] for f in expansion["families"]}["p"] is False


# MPX-A2
def test_the_declaration_is_per_component_type(components: dict[str, Any]) -> None:
    link = _expansion(components, "Link")
    process = _expansion(components, "Process")

    # The quirk this exists to absorb: Link's coefficient base carries no suffix
    # because Link declares it unsuffixed, Process's does because it does not.
    assert _base_of(link, "efficiency") == "efficiency"
    assert _base_of(process, "rate") == "rate1"
    assert _base_of(link, "bus") == "bus1"
    assert _base_of(process, "bus") == "bus1"
    assert _base_of(link, "delay") == "delay"
    assert _base_of(process, "delay") == "delay1"


# MPX-A3
def test_a_single_port_component_declares_no_expansion(components: dict[str, Any]) -> None:
    assert "port_expansion" not in components["Generator"]
    assert "port_expansion" not in components["Load"]


# MPX-A4
def test_the_declared_rule_matches_the_pypsa_it_was_built_from(
    components: dict[str, Any],
) -> None:
    # The declaration is hand-written, because the rule lives in PyPSA's Python
    # and the generator only reads its CSVs. This is what keeps it honest.
    from pypsa.components._types.links import Links
    from pypsa.components._types.processes import Processes
    from pypsa.constants import RE_PORTS_GE_2

    for name, component_class in (("Link", Links), ("Process", Processes)):
        expansion = _expansion(components, name)
        # _coefficient_attr is a property, so the value comes from its getter
        # rather than the class attribute. vars() keeps this untyped, which is
        # the point: these are PyPSA internals, not a contract.
        coefficient = vars(component_class)["_coefficient_attr"].fget(component_class)
        assert coefficient in {f["name"] for f in expansion["families"]}

        for family in expansion["families"]:
            unsuffixed = family["name"] in component_class._unsuffixed_attrs
            expected = family["name"] if unsuffixed else f"{family['name']}1"
            assert family["base"] == expected, f"{name}.{family['name']}"

        assert RE_PORTS_GE_2.match(f"bus{expansion['min_port']}")
        assert not RE_PORTS_GE_2.match(f"bus{expansion['min_port'] - 1}")
