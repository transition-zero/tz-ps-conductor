"""The registry carries PyPSA's port-expansion rule, and it matches PyPSA.

PyPSA grows extra ports per network instance - `bus2`, `efficiency2` - from a rule
in code rather than a row in `component_attrs`. The registry generator only reads
those CSVs, so the rule has to be declared alongside it. These tests are what stop
the declaration drifting from what PyPSA actually does: which component types can
grow ports, which families they grow, which attribute each expands, and how the
ports are numbered.
"""

from __future__ import annotations

import json
import re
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


def test_a_multi_port_component_declares_its_expansion_rule(components: dict[str, Any]) -> None:
    expansion = _expansion(components, "Link")

    assert {f["name"] for f in expansion["families"]} == {
        "bus",
        "efficiency",
        "delay",
        "cyclic_delay",
        "p",
    }
    # p is the per-port power series the solver writes back, so the input
    # projections skip it exactly as they skip p0 and p1.
    assert {f["name"]: f["input"] for f in expansion["families"]}["p"] is False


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


def test_a_single_port_component_declares_no_expansion(components: dict[str, Any]) -> None:
    assert "port_expansion" not in components["Generator"]
    assert "port_expansion" not in components["Load"]


def test_the_declared_rule_matches_the_pypsa_it_was_built_from(
    components: dict[str, Any],
) -> None:
    # The declaration is hand-written, because the rule lives in PyPSA's Python
    # and the generator only reads its CSVs. This is what keeps it honest.
    from pypsa.components._types.links import Links
    from pypsa.components._types.processes import Processes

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


def test_every_family_pypsa_expands_is_declared(components: dict[str, Any]) -> None:
    # The family names are hand-written in generate_registry.py, and the test
    # above only walks the ones we declared - so a family PyPSA adds upstream
    # would go unnoticed. This asks PyPSA instead: attach a port and read back
    # which attributes it grew. Port 7 rather than 2, so an attribute whose own
    # name happens to end in the digit cannot be mistaken for an expansion.
    import pypsa

    network = pypsa.Network()
    for bus in ("b0", "b1", "b7"):
        network.add("Bus", bus)

    declared_by_list_name = {
        entry["list_name"]: {f["name"] for f in entry["port_expansion"]["families"]}
        for entry in components.values()
        if "port_expansion" in entry
    }
    for component_name, entry in components.items():
        if "port_expansion" not in entry:
            continue
        network.add(component_name, "x", bus0="b0", bus1="b1", bus7="b7")
        grown = network.c[entry["list_name"]]
        expanded = set(grown.defaults.index) | set(grown.dynamic)
        families = {match.group(1) for name in expanded if (match := re.fullmatch(r"(.+)7", name))}
        assert families == declared_by_list_name[entry["list_name"]], component_name


def test_every_multi_port_component_pypsa_declares_is_covered(
    components: dict[str, Any],
) -> None:
    # PyPSA marks these with a mixin. The declaration is keyed by hand, so a
    # third multi-port type would otherwise be emitted with extras forbidden and
    # every bus2 on it refused.
    from pypsa.components._types.mixin.multiports import _Multiport

    # The class name lowercased is the registry's list_name, so this needs no
    # guess at how a component pluralises.
    upstream = {cls.__name__.lower() for cls in _Multiport.__subclasses__()}
    declared = {c["list_name"] for c in components.values() if "port_expansion" in c}

    assert upstream == declared


def test_the_declared_numbering_matches_pypsas(components: dict[str, Any]) -> None:
    # PORT_PATTERN is transcribed from RE_PORTS_GE_2, which the generator never
    # reads. The candidates span both ends of the numbering, so an upper bound
    # or a leading zero appearing upstream fails here.
    from pypsa.constants import RE_PORTS_GE_2

    ours = re.compile(f"^bus{_expansion(components, 'Link')['port_pattern']}$")
    for candidate in ("bus1", "bus2", "bus9", "bus02", "bus10", "bus1000", "bus1x", "bus", "bus-1"):
        assert bool(ours.match(candidate)) is bool(RE_PORTS_GE_2.match(candidate)), candidate
