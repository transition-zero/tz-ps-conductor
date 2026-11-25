from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    AttributeRefusal,
    ComponentDriver,
    ComponentEdit,
    ComponentRefusal,
    Curve,
    EditKind,
    ReferrerKind,
    RuleBroken,
    WriteWarning,
)
from tests.acceptance.dsl.templates import CALLIOPE_NOTEBOOK

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

COMPONENT_TYPES = {
    "bus": "Bus",
    "carrier": "Carrier",
    "generator": "Generator",
    "global": "Global",
    "global constraint": "GlobalConstraint",
    "line": "Line",
    "line type": "LineType",
    "link": "Link",
    "load": "Load",
    "node": "Node",
    "process": "Process",
    "shape": "Shape",
    "store": "Store",
    "tech": "Tech",
    "tech node": "TechNode",
    "transformer": "Transformer",
}
TYPE_WORD = "|".join(sorted(COMPONENT_TYPES, key=len, reverse=True))
"""Every word for a component type, longest first, so that ``tech node`` is not read as
``tech``."""

_DEFAULTS: dict[str, dict[str, object]] = {
    "Generator": {"p_nom": 100.0, "marginal_cost": 50.0},
    "Tech": {"base_tech": "supply"},
}
_TECH_NODE = "TechNode"
_TRANSMISSION = "transmission"
# The value of the port a link or a process converts through, which an extra port's value
# is set beside: efficiency2 grows from a link's efficiency, rate2 from a process's rate1.
_PORT_DEFAULTS: dict[str, dict[str, object]] = {
    "Link": {"efficiency": 0.7},
    "Process": {"rate1": 0.4},
}
_SLASHED_NAME = "north/south"
_REFUSALS: dict[str, ComponentRefusal] = {
    "the name is taken": "taken",
    "the network changed since it was read": "stale",
    "the network does not hold it": "not held",
    "a value is not one its attribute takes": "invalid value",
}
_COMPONENT = rf'({TYPE_WORD}) "([^"]+)"'
_NEEDED = re.compile(rf"(?P<referrers>{_COMPONENT}(?:(?:, | and ){_COMPONENT})*) needs? it")
_UNRESOLVED = re.compile(
    rf'{_COMPONENT} names (?P<referred_type>\w+) "(?P<referred>[^"]+)"'
    r"(?: through (?P<port>\w+))?, which the network does not hold"
)
_NAMED_COMPONENT = rf'(?P<component_type>{TYPE_WORD}) "(?P<name>[^"]+)"'
_RULE_BROKEN = re.compile(
    rf"the (?P<attribute>\S+) of {_NAMED_COMPONENT} breaks a rule: (?P<message>.+)"
)
_HOLDING = re.compile(r"(?P<attribute>\S+) (?P<value>.+)")
_HOLDING_BREAK = re.compile(r'"|(?:, | and )(?=[A-Za-z_]\w* )')
_ATTRIBUTE_REFUSALS: tuple[tuple[re.Pattern[str], AttributeRefusal], ...] = (
    (re.compile(rf"{_NAMED_COMPONENT} lacks an? (?P<attribute>\w+)"), "missing"),
    (re.compile(rf"{_NAMED_COMPONENT} has no attribute (?P<attribute>\w+)"), "unknown"),
    (
        re.compile(rf"the (?P<attribute>\w+) of {_NAMED_COMPONENT} cannot vary over time"),
        "not series-capable",
    ),
    (re.compile(rf"the (?P<attribute>\w+) of {_NAMED_COMPONENT} takes no curve"), "takes no curve"),
    (
        re.compile(rf"the (?P<attribute>\w+) curve of {_NAMED_COMPONENT} names a breakpoint twice"),
        "breakpoint twice",
    ),
)
_REFERRER_KINDS: dict[str, ReferrerKind] = {"needed": "needs", "named": "names"}


class ComponentDsl:
    """``component_type`` is the modeller's word for the type, such as ``bus`` or
    ``generator``."""

    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._planned: list[ComponentEdit] = []

    @property
    def _driver(self) -> ComponentDriver:
        return self._root.drivers.component

    @property
    def _network(self) -> tuple[str, str]:
        return self._root.project.name, self._root.project.network_name

    def has_component(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        carrier: str | None = None,
    ) -> None:
        held_type = COMPONENT_TYPES[component_type]
        attributes = _build_defaults(held_type, name)
        if bus is not None:
            attributes["bus"] = bus
        if carrier is not None:
            attributes["carrier"] = carrier
        self._driver.has_component(*self._network, held_type, name, attributes)

    def has_holding(self, component_type: str, name: str, holdings: str) -> None:
        """``holdings`` is as ``ensure_feasibility false and math "milp: null"``."""
        held_type = COMPONENT_TYPES[component_type]
        attributes = {**_build_defaults(held_type, name), **parse_holdings(holdings)}
        self._driver.has_component(*self._network, held_type, name, attributes)

    def has_capacity_limit(self, name: str, carrier: str, limit: float) -> None:
        """A GlobalConstraint holding the capacity built of ``carrier`` at most ``limit``."""
        attributes = {
            "type": "tech_capacity_expansion_limit",
            "carrier_attribute": carrier,
            "sense": "<=",
            "constant": limit,
        }
        self._driver.has_component(*self._network, "GlobalConstraint", name, attributes)

    def has_transmission_tech(self, name: str, link_from: str, link_to: str) -> None:
        attributes = {"base_tech": _TRANSMISSION, "link_from": link_from, "link_to": link_to}
        self._driver.has_component(*self._network, "Tech", name, attributes)

    def has_inactive_extendable_generator(self, name: str, carrier: str, bus: str) -> None:
        attributes = {"bus": bus, "carrier": carrier, "p_nom_extendable": True, "active": False}
        self._driver.has_component(*self._network, "Generator", name, attributes)

    def has_value(self, component_type: str, name: str, attribute: str, value: str) -> None:
        """``value`` is the modeller's words for it, as ``parse_value`` reads them."""
        self._driver.has_values(
            *self._network, COMPONENT_TYPES[component_type], name, {attribute: parse_value(value)}
        )

    def has_link(self, name: str, buses: Sequence[str]) -> None:
        attributes = {f"bus{port}": bus for port, bus in enumerate(buses)}
        self._driver.has_component(*self._network, "Link", name, attributes)

    def has_line(self, name: str, buses: Sequence[str]) -> None:
        attributes = {f"bus{port}": bus for port, bus in enumerate(buses)}
        self._driver.has_component(*self._network, "Line", name, attributes)

    def has_shape(self, name: str, component_type: str, component: str) -> None:
        attributes = {"component": COMPONENT_TYPES[component_type], "idx": component}
        self._driver.has_component(*self._network, "Shape", name, attributes)

    def add(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        attributes: Mapping[str, object] | None = None,
    ) -> None:
        added = dict(attributes or {})
        if bus is not None:
            added["bus"] = bus
        self._driver.add(*self._network, COMPONENT_TYPES[component_type], name, added)

    def add_holding(self, component_type: str, name: str, holdings: str | None = None) -> None:
        held_type = COMPONENT_TYPES[component_type]
        attributes = {**_build_defaults(held_type, name), **parse_holdings(holdings)}
        self._driver.add(*self._network, held_type, name, attributes)

    def add_tech_node(self, name: str, tech: str, node: str) -> None:
        self._driver.add(*self._network, _TECH_NODE, name, {"tech": tech, "node": node})

    def add_calliope_notebook(self) -> None:
        """Each component of the two-region notebook network, one write each, in the order
        the notebook writes them."""
        for component_type, name, attributes in CALLIOPE_NOTEBOOK:
            self._driver.add(*self._network, component_type, name, attributes)

    def change_to_hold(self, component_type: str, name: str, holdings: str) -> None:
        self.change(component_type, name, parse_holdings(holdings))

    def add_with_ports(
        self,
        component_type: str,
        name: str,
        buses: Sequence[str],
        attributes: Mapping[str, object] | None = None,
    ) -> None:
        held_type = COMPONENT_TYPES[component_type]
        self._driver.add(
            *self._network, held_type, name, _build_ported(held_type, buses, attributes)
        )

    def add_with_curve(
        self, component_type: str, name: str, bus: str | None, attribute: str, curve: str
    ) -> None:
        self.add(component_type, name, bus, {attribute: parse_value(curve)})

    def add_with_ports_and_curve(
        self,
        component_type: str,
        name: str,
        buses: Sequence[str],
        nominal_power: float,
        attribute: str,
        curve: str,
    ) -> None:
        self.add_with_ports(
            component_type, name, buses, {"p_nom": nominal_power, attribute: parse_value(curve)}
        )

    def add_shape(self, name: str, component_type: str, component: str) -> None:
        attributes = {"component": COMPONENT_TYPES[component_type], "idx": component}
        self._driver.add(*self._network, "Shape", name, attributes)

    def change(
        self,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: str | None = None,
    ) -> None:
        self._driver.change(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            attributes,
            () if cleared is None else (cleared,),
        )

    def remove(self, component_type: str, name: str, *, with_dependents: bool = False) -> None:
        self._driver.remove(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            with_dependents=with_dependents,
        )

    def read(self) -> None:
        self._driver.read(*self._network)

    def plan_add(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        attributes: Mapping[str, object] | None = None,
    ) -> None:
        held_type = COMPONENT_TYPES[component_type]
        added = dict(_DEFAULTS.get(held_type, {}))
        if bus is not None:
            added["bus"] = bus
        added.update(attributes or {})
        self._planned.append(ComponentEdit("add", held_type, name, added))

    def plan_add_holding(self, component_type: str, name: str, holdings: str | None) -> None:
        held_type = COMPONENT_TYPES[component_type]
        attributes = {**_build_defaults(held_type, name), **parse_holdings(holdings)}
        self._planned.append(ComponentEdit("add", held_type, name, attributes))

    def plan_add_tech_node(self, name: str, tech: str, node: str, holdings: str | None) -> None:
        attributes = {"tech": tech, "node": node, **parse_holdings(holdings)}
        self._planned.append(ComponentEdit("add", _TECH_NODE, name, attributes))

    def plan_change_to_hold(self, component_type: str, name: str, holdings: str) -> None:
        self.plan_change(component_type, name, parse_holdings(holdings))

    def plan_add_with_ports(self, component_type: str, name: str, buses: Sequence[str]) -> None:
        held_type = COMPONENT_TYPES[component_type]
        self._planned.append(
            ComponentEdit("add", held_type, name, _build_ported(held_type, buses, None))
        )

    def plan_change(self, component_type: str, name: str, attributes: Mapping[str, object]) -> None:
        self._planned.append(
            ComponentEdit("change", COMPONENT_TYPES[component_type], name, dict(attributes))
        )

    def plan_series(
        self, component_type: str, name: str, attribute: str, values: Sequence[float]
    ) -> None:
        self.plan_change(component_type, name, {attribute: list(values)})

    def plan_rename(self, component_type: str, name: str, new_name: str) -> None:
        self._planned.append(
            ComponentEdit("rename", COMPONENT_TYPES[component_type], name, {"name": new_name})
        )

    def plan_remove(self, component_type: str, name: str, *, with_dependents: bool = False) -> None:
        kind: EditKind = "remove with dependents" if with_dependents else "remove"
        self._planned.append(ComponentEdit(kind, COMPONENT_TYPES[component_type], name))

    def save_planned(self) -> None:
        planned, self._planned = self._planned, []
        self._driver.save_edits(*self._network, planned)

    def confirm_addition_refused(
        self,
        component_type: str,
        name: str,
        referred_type: str,
        referred: str,
        port: str | None = None,
    ) -> None:
        """Without ``port``, the reference is the attribute named for the type it refers to,
        as ``bus``."""
        self._driver.confirm_refused_as_unresolved(
            self.build_location(component_type, name, port or referred_type), referred
        )

    def confirm_write_refused(
        self, component_type: str, name: str, attribute: str, cause: AttributeRefusal
    ) -> None:
        self._driver.confirm_refused_at(self.build_location(component_type, name, attribute), cause)

    def build_location(self, component_type: str, name: str, attribute: str) -> str:
        """Where a write's refusal or warning is located, as ``Generator.g.carrier``."""
        return f"{COMPONENT_TYPES[component_type]}.{name}.{attribute}"

    def rename(self, component_type: str, name: str, new_name: str) -> None:
        self._driver.rename(*self._network, COMPONENT_TYPES[component_type], name, new_name)

    def rename_to_slashed_name(self, component_type: str, name: str) -> None:
        self.rename(component_type, name, _SLASHED_NAME)

    def confirm_present(self, component_type: str, name: str) -> None:
        self._driver.confirm_present(*self._network, COMPONENT_TYPES[component_type], name)

    def confirm_present_under_slashed_name(self, component_type: str) -> None:
        self.confirm_present(component_type, _SLASHED_NAME)

    def confirm_absent(self, component_type: str, name: str) -> None:
        self._driver.confirm_absent(*self._network, COMPONENT_TYPES[component_type], name)

    def confirm_connected(
        self, component_type: str, name: str, bus: str, port: str | None = None
    ) -> None:
        self._driver.confirm_refers_to(
            *self._network, COMPONENT_TYPES[component_type], name, port or "bus", bus
        )

    def confirm_carrier(self, component_type: str, name: str, carrier: str) -> None:
        self._driver.confirm_refers_to(
            *self._network, COMPONENT_TYPES[component_type], name, "carrier", carrier
        )

    def confirm_shape_drawn_for(self, name: str, component_type: str, component: str) -> None:
        self._driver.confirm_refers_to(
            *self._network, "Shape", name, "component", COMPONENT_TYPES[component_type]
        )
        self._driver.confirm_refers_to(*self._network, "Shape", name, "idx", component)

    def confirm_held(self, component_type: str, name: str, attribute: str, value: str) -> None:
        """``value`` is the modeller's words for it, as ``parse_value`` reads them."""
        self._driver.confirm_refers_to(
            *self._network, COMPONENT_TYPES[component_type], name, attribute, parse_value(value)
        )

    def confirm_value(self, component_type: str, name: str, attribute: str, value: float) -> None:
        self._driver.confirm_refers_to(
            *self._network, COMPONENT_TYPES[component_type], name, attribute, value
        )

    def confirm_not_extendable(self, component_type: str, name: str) -> None:
        self._driver.confirm_refers_to(
            *self._network, COMPONENT_TYPES[component_type], name, "p_nom_extendable", False
        )

    def confirm_value_in(
        self, network: str, component_type: str, name: str, attribute: str, value: float
    ) -> None:
        self._driver.confirm_refers_to(
            self._root.project.name,
            network,
            COMPONENT_TYPES[component_type],
            name,
            attribute,
            value,
        )

    def confirm_unset(self, component_type: str, name: str, attributes: Sequence[str]) -> None:
        for attribute in attributes:
            self._driver.confirm_unset(
                *self._network, COMPONENT_TYPES[component_type], name, attribute
            )

    def confirm_holds_only(self, component_type: str, name: str, attributes: Sequence[str]) -> None:
        self._driver.confirm_holds_only(
            *self._network, COMPONENT_TYPES[component_type], name, attributes
        )

    def confirm_curve(self, component_type: str, name: str, attribute: str, curve: str) -> None:
        self._driver.confirm_curve(
            *self._network, COMPONENT_TYPES[component_type], name, attribute, parse_curve(curve)
        )

    def confirm_curve_in(
        self, network: str, component_type: str, name: str, attribute: str, curve: str | None
    ) -> None:
        """None confirms that the component holds no curve."""
        self._driver.confirm_curve(
            self._root.project.name,
            network,
            COMPONENT_TYPES[component_type],
            name,
            attribute,
            None if curve is None else parse_curve(curve),
        )

    def confirm_no_single_value(self, component_type: str, name: str, attribute: str) -> None:
        self._driver.confirm_no_single_value(
            *self._network, COMPONENT_TYPES[component_type], name, attribute
        )

    def confirm_no_single_value_in(
        self, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        self._driver.confirm_no_single_value(
            self._root.project.name, network, COMPONENT_TYPES[component_type], name, attribute
        )

    def confirm_new_version(self) -> None:
        self._driver.confirm_new_version()

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_refused(self, reason: str) -> None:
        """``reason`` is the modeller's words, such as ``the name is taken`` or ``generator
        "g" and link "l" need it``."""
        needed = _NEEDED.fullmatch(reason)
        if needed is not None:
            referrers = re.findall(_COMPONENT, needed["referrers"])
            self._driver.confirm_refused_as_needed(
                [(COMPONENT_TYPES[component_type], name) for component_type, name in referrers]
            )
            return
        unresolved = _UNRESOLVED.fullmatch(reason)
        if unresolved is not None:
            component_type, name = unresolved.group(1, 2)
            self.confirm_addition_refused(
                component_type,
                name,
                unresolved["referred_type"],
                unresolved["referred"],
                unresolved["port"],
            )
            return
        broken = _RULE_BROKEN.fullmatch(reason)
        if broken is not None:
            location = self.build_location(
                broken["component_type"], broken["name"], broken["attribute"]
            )
            self._driver.confirm_refused_for_rules([RuleBroken(location, broken["message"])])
            return
        for pattern, cause in _ATTRIBUTE_REFUSALS:
            refused = pattern.fullmatch(reason)
            if refused is not None:
                self.confirm_write_refused(
                    refused["component_type"], refused["name"], refused["attribute"], cause
                )
                return
        self._driver.confirm_refused(_REFUSALS[reason])

    def confirm_refused_for_rules(self, table: Sequence[Sequence[str]]) -> None:
        """``table`` names its columns ``component``, ``attribute`` and ``message``; each
        component is as ``tech node "ccgt@region1"``."""
        header, *rows = table
        if list(header) != ["component", "attribute", "message"]:
            raise ValueError(f"a rule table names component, attribute and message, not {header}")
        problems = []
        for component, attribute, message in rows:
            named = re.fullmatch(_NAMED_COMPONENT, component)
            if named is None:
                raise ValueError(f"{component!r} is not a component type and a quoted name")
            location = self.build_location(named["component_type"], named["name"], attribute)
            problems.append(RuleBroken(location, message))
        self._driver.confirm_refused_for_rules(problems)

    def confirm_warned_of_nothing(self) -> None:
        self._driver.confirm_warned([])

    def confirm_warned_names_nothing(self, attribute: str, component_type: str, name: str) -> None:
        location = self.build_location(component_type, name, attribute)
        self._driver.confirm_warned([WriteWarning("names nothing", location)])

    def confirm_warned_below_zero(
        self, attribute: str, component_type: str, name: str, value: float
    ) -> None:
        location = self.build_location(component_type, name, attribute)
        self._driver.confirm_warned([WriteWarning("below zero", location, value)])

    def read_referrers(self, component_type: str, name: str) -> None:
        self._driver.read_referrers(*self._network, COMPONENT_TYPES[component_type], name)

    def confirm_referrers(self, kind: str, references: Sequence[tuple[str, str, str]]) -> None:
        """``kind`` is ``needed`` or ``named``; each reference is a component type, a name and
        the attribute that refers."""
        self._driver.confirm_referrers(
            _REFERRER_KINDS[kind],
            [
                (COMPONENT_TYPES[component_type], name, attribute)
                for component_type, name, attribute in references
            ],
        )

    def confirm_dependents(self, components: Sequence[tuple[str, str]]) -> None:
        self._driver.confirm_dependents(
            [(COMPONENT_TYPES[component_type], name) for component_type, name in components]
        )

    def confirm_present_in(
        self,
        network: str,
        project: str | None,
        component_type: str,
        name: str,
        bus: str | None = None,
    ) -> None:
        held_type = COMPONENT_TYPES[component_type]
        located = (
            self._root.project.find_name(project),
            self._root.project.find_network_name(network, project),
        )
        self._driver.confirm_present(*located, held_type, name)
        if bus is not None:
            self._driver.confirm_refers_to(*located, held_type, name, "bus", bus)


def parse_value(text: str) -> object:
    """The modeller's words for a value: ``"wind"`` is a text, ``true`` or ``false`` a
    yes-or-no value, ``0.0:0.0, 500.0:400.0`` a curve, ``0.1, 0.4`` a series, and anything
    else one number. A curve keeps each breakpoint as written, so ``0`` and ``0.0`` stay two
    breakpoints for the system to refuse."""
    if text.startswith('"') and text.endswith('"'):
        return text[1:-1]
    if text in ("true", "false"):
        return text == "true"
    if ":" in text:
        return dict(_split_breakpoint(breakpoint) for breakpoint in text.split(", "))
    if ", " in text:
        return [float(value) for value in text.split(", ")]
    return float(text)


def parse_holdings(text: str | None) -> dict[str, object]:
    """``base_tech "transmission", link_from "region1" and flow_cap_max 10``, each value as
    ``parse_value`` reads it."""
    if text is None:
        return {}
    holdings: dict[str, object] = {}
    for piece in _split_holdings(text):
        held = _HOLDING.fullmatch(piece)
        if held is None:
            raise ValueError(f"{piece!r} is not an attribute and its value")
        holdings[held["attribute"]] = parse_value(held["value"])
    return holdings


def _split_holdings(text: str) -> list[str]:
    # A separator ends a holding only outside quotes and before the next attribute's name,
    # so a series, a curve and a quoted text keep their own commas and "and".
    pieces: list[str] = []
    start = 0
    is_quoted = False
    for found in _HOLDING_BREAK.finditer(text):
        if found.group() == '"':
            is_quoted = not is_quoted
        elif not is_quoted:
            pieces.append(text[start : found.start()])
            start = found.end()
    pieces.append(text[start:])
    return pieces


def parse_curve(text: str) -> Curve:
    """``0.0:0.0, 500.0:400.0`` as each breakpoint's output and value, in that order."""
    return [(float(output), value) for output, value in map(_split_breakpoint, text.split(", "))]


def _split_breakpoint(text: str) -> tuple[str, float]:
    output, value = text.split(":")
    return output, float(value)


def _build_defaults(held_type: str, name: str) -> dict[str, object]:
    """A tech node named tech@node names that tech and that node."""
    defaults = dict(_DEFAULTS.get(held_type, {}))
    if held_type == _TECH_NODE and "@" in name:
        tech, node = name.split("@", 1)
        defaults.update(tech=tech, node=node)
    return defaults


def _build_ported(
    held_type: str, buses: Sequence[str], attributes: Mapping[str, object] | None
) -> dict[str, object]:
    ported: dict[str, object] = dict(_PORT_DEFAULTS.get(held_type, {}))
    ported.update({f"bus{port}": bus for port, bus in enumerate(buses)})
    ported.update(attributes or {})
    return ported
