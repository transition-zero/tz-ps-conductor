from __future__ import annotations

import re
from collections.abc import Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import HandleEdit, NetworkObjectDriver
from tests.acceptance.dsl.component import COMPONENT_TYPES, parse_curve, parse_value
from tests.acceptance.dsl.time_series_values import parse_given_value, parse_value_refusals

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_SET_CURVE = re.compile(r"the (?P<attribute>\w+) curve to (?P<value>.+)")
_SET = re.compile(r"the (?P<attribute>\w+) to (?P<value>.+)")
_READ_CURVE = re.compile(r"reads the (?P<attribute>\w+) curve")
_READ = re.compile(r"reads the (?P<attribute>\w+)")
_GIVEN = re.compile(r"the (?P<attribute>\w+) set to (?P<value>.+)")
_HOURS = re.compile(r"the (?P<count>\d+) hours from (?P<first>.+)")
_LABEL = re.compile(r'"([^"]*)"')
_CHAINED = re.compile(
    r'(?P<component_type>\w+) "(?P<name>[^"]+)"(?: on bus "(?P<bus>[^"]+)")?'
    r"(?: with an? (?P<attribute>\w+) of (?P<value>.+))?"
)
_UNDECLARED = ("Widget", "w")
_RESERVED_VALUES: dict[str, object] = {
    "name": "b",
    "component_type": "Generator",
    "unmapped": {"x": 1.0},
}
_EVERY_COMPONENT = "components"
_PLURALS = {"buses": "Bus", "transformers": "Transformer"}


class NetworkObjectDsl:
    """The network object a notebook holds, and the handles and classes it reaches its
    components by."""

    def __init__(self, root: Dsl) -> None:
        self._root = root

    @property
    def _driver(self) -> NetworkObjectDriver:
        return self._root.drivers.network_object

    @property
    def _network(self) -> tuple[str, str]:
        return self._root.project.name, self._root.project.network_name

    def get_handle(self, component_type: str, name: str) -> None:
        self._driver.get_handle(*self._network, COMPONENT_TYPES[component_type], name)

    def update_through_handle(self, edits: str) -> None:
        """``edits`` is the modeller's words, each edit after ``, then``, such as ``sets the
        p_nom to 120, then clears the p_max_pu``."""
        self._driver.update_through_handle([_parse_edit(edit) for edit in edits.split(", then ")])

    def add(
        self,
        component_type: str,
        name: str,
        bus: str,
        attribute: str,
        value: str,
        *,
        replace: bool = False,
    ) -> None:
        self._driver.add(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            {"bus": bus, attribute: parse_value(value)},
            replace=replace,
        )

    def remove(self, component_type: str, name: str) -> None:
        self._driver.remove(*self._network, COMPONENT_TYPES[component_type], name)

    def find_by_class(self, component_type: str, name: str) -> None:
        self._driver.find_by_class(*self._network, COMPONENT_TYPES[component_type], name)

    def find_by_foreign_class(self) -> None:
        self._driver.find_by_foreign_class(*self._network)

    def add_by_class(
        self, component_type: str, name: str, attribute: str | None = None, value: str = ""
    ) -> None:
        self._driver.add_by_class(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            {} if attribute is None else {attribute: parse_value(value)},
        )

    def add_by_class_with_value_beside(
        self, component_type: str, name: str, attribute: str, value: str, *, replace: bool
    ) -> None:
        self._driver.add_by_class_with_values_beside(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            {attribute: parse_value(value)},
            replace=replace,
        )

    def add_by_keyword(self, component_type: str, name: str) -> None:
        self._driver.add_by_keyword(*self._network, COMPONENT_TYPES[component_type], name)

    def add_with_reserved_keyword(
        self, component_type: str, name: str, keyword: str, *, replace: bool
    ) -> None:
        self._driver.add(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            {keyword: _RESERVED_VALUES[keyword]},
            replace=replace,
        )

    def build_in_one_chain(self, labels: str, components: str) -> None:
        """``labels`` is as ``"t0", "t1"``, and ``components`` each component after
        ``, then adds``, as ``generator "wind" on bus "a" with a p_nom of 100``."""
        built: list[tuple[str, str, dict[str, object]]] = []
        for written in components.split(", then adds "):
            found = _CHAINED.fullmatch(written)
            if found is None:
                raise ValueError(f"no component reads {written!r}")
            attributes: dict[str, object] = {}
            if found["bus"] is not None:
                attributes["bus"] = found["bus"]
            if found["attribute"] is not None:
                attributes[found["attribute"]] = parse_value(found["value"])
            built.append((COMPONENT_TYPES[found["component_type"]], found["name"], attributes))
        self._driver.build_in_one_chain(*self._network, _LABEL.findall(labels), built)

    def assign_snapshots(self, labels: str) -> None:
        self._driver.assign_snapshots(*self._network, _LABEL.findall(labels))

    def add_or_replace_by_class(
        self, component_type: str, name: str, attribute: str, value: str
    ) -> None:
        self._driver.add_by_class(
            *self._network,
            COMPONENT_TYPES[component_type],
            name,
            {attribute: parse_value(value)},
            replace=True,
        )

    def remove_by_form(
        self, component_type: str, name: str, form: str, *, if_present: bool = False
    ) -> None:
        """``form`` is ``class`` or ``type and name``."""
        remove = self._driver.remove_by_class if form == "class" else self._driver.remove_by_name
        remove(*self._network, COMPONENT_TYPES[component_type], name, if_present=if_present)

    def remove_undeclared(self, *, if_present: bool) -> None:
        self._driver.remove_by_name(*self._network, *_UNDECLARED, if_present=if_present)

    def add_with_values(
        self,
        component_type: str,
        name: str,
        buses: Sequence[str],
        values: str | None,
        *,
        replace: bool = False,
    ) -> None:
        """``buses`` names the bus, or each port's bus in order. ``values`` is each value in
        the modeller's words, as ``the p_max_pu set to 0.1, 0.4 and the p_nom set to 100``,
        or None for none."""
        attributes: dict[str, object] = _build_buses(buses)
        for written in [] if values is None else values.removeprefix("the ").split(" and the "):
            found = _GIVEN.fullmatch(f"the {written}")
            if found is None:
                raise ValueError(f"no value reads {written!r}")
            attributes[found["attribute"]] = parse_given_value(found["value"])
        self._driver.add(
            *self._network, COMPONENT_TYPES[component_type], name, attributes, replace=replace
        )

    def set_hourly_snapshots(self, hours: str) -> None:
        """``hours`` is as ``the 2 hours from 2013-01-01 00:00``."""
        found = _HOURS.fullmatch(hours)
        if found is None:
            raise ValueError(f"no snapshots read {hours!r}")
        self._driver.set_hourly_snapshots(*self._network, found["first"], int(found["count"]))

    def confirm_landed(self) -> None:
        self._driver.confirm_landed()

    def confirm_refused_because(self, reasons: str) -> None:
        self._driver.confirm_refused_because(parse_value_refusals(reasons))

    def confirm_holds_values(
        self, component_type: str, name: str, attribute: str, values: str | None
    ) -> None:
        """``values`` is as ``0.1, 0.4``, or None for no value."""
        self._driver.confirm_holds_values(
            COMPONENT_TYPES[component_type],
            name,
            attribute,
            None if values is None else [float(value) for value in values.split(", ")],
        )

    def confirm_snapshots(self, labels: str) -> None:
        """``labels`` is as ``"t0", "t1"``."""
        self._driver.confirm_snapshots(_LABEL.findall(labels))

    def confirm_handle_reaches(self, component_type: str, name: str) -> None:
        self._driver.confirm_handle_reaches(COMPONENT_TYPES[component_type], name)

    def confirm_handle_answered(self) -> None:
        self._driver.confirm_handle_answered()

    def confirm_handle_reads(self, attribute: str, value: str | None) -> None:
        """``value`` is the modeller's words for it, or None for no value."""
        self._driver.confirm_handle_reads(attribute, None if value is None else parse_value(value))

    def confirm_handle_reads_curve(self, attribute: str, curve: str | None) -> None:
        self._driver.confirm_handle_reads_curve(
            attribute, None if curve is None else parse_curve(curve)
        )

    def confirm_handle_lacks(self, attribute: str) -> None:
        self._driver.confirm_handle_lacks(attribute)

    def confirm_handle_answered_curve(self, curve: str | None) -> None:
        self._driver.confirm_handle_answered_curve(None if curve is None else parse_curve(curve))

    def confirm_refused_at(self, attributes: str, *, names_set_curve: bool = False) -> None:
        """``attributes`` is as ``p_nomm and the bus``."""
        self._driver.confirm_refused_at(
            re.split(r", the | and the ", attributes), names_set_curve=names_set_curve
        )

    def confirm_refused_as_not_held(self, component_type: str, name: str) -> None:
        self._driver.confirm_refused_as_not_held(COMPONENT_TYPES[component_type], name)

    def confirm_refused_as_taken(self, component_type: str, name: str) -> None:
        self._driver.confirm_refused_as_taken(COMPONENT_TYPES[component_type], name)

    def confirm_refused_as_undeclared_type(self) -> None:
        self._driver.confirm_refused_as_undeclared_type()

    def confirm_undeclared_refused_as_not_held(self) -> None:
        self._driver.confirm_refused_as_not_held(*_UNDECLARED)

    def confirm_refused_as_call_not_taken(self) -> None:
        self._driver.confirm_refused_as_call_not_taken()

    def confirm_holds_none(self, components: str) -> None:
        """``components`` is ``components`` for every type, or a type's plural."""
        if components == _EVERY_COMPONENT:
            self._driver.confirm_component_names(None, [])
            return
        self._driver.confirm_component_names(_PLURALS[components], [])

    def confirm_holds_only(self, component_type: str, name: str) -> None:
        self._driver.confirm_component_names(COMPONENT_TYPES[component_type], [name])

    def confirm_holds(self, component_type: str, name: str, attribute: str, value: str) -> None:
        self._driver.confirm_holds(
            COMPONENT_TYPES[component_type], name, attribute, parse_value(value)
        )

    def confirm_absent(self, component_type: str, name: str) -> None:
        self._driver.confirm_absent(COMPONENT_TYPES[component_type], name)

    def confirm_results_dropped(self, component_type: str, name: str, attribute: str) -> None:
        self._driver.confirm_results_dropped(COMPONENT_TYPES[component_type], name, attribute)

    def confirm_found(self, component_type: str, name: str, attribute: str, value: str) -> None:
        self._driver.confirm_found(
            COMPONENT_TYPES[component_type], name, attribute, parse_value(value)
        )

    def confirm_found_by_class(
        self, component_type: str, name: str, attribute: str | None = None, value: str = ""
    ) -> None:
        self._driver.confirm_found_by_class(
            COMPONENT_TYPES[component_type],
            name,
            attribute,
            None if attribute is None else parse_value(value),
        )

    def confirm_answered_network_object(self) -> None:
        self._driver.confirm_answered_network_object()

    def confirm_removed(self, component_type: str, name: str) -> None:
        self._driver.confirm_removed(COMPONENT_TYPES[component_type], name)

    def confirm_answered_nothing(self) -> None:
        self._driver.confirm_answered_nothing()


def _parse_edit(edit: str) -> HandleEdit:
    if edit.startswith("sets "):
        written = edit.removeprefix("sets ").split(" and ")
        curves = [_SET_CURVE.fullmatch(part) for part in written]
        if all(curves):
            return HandleEdit(
                "set curve",
                {found["attribute"]: parse_value(found["value"]) for found in curves if found},
            )
        values = {part: _SET.fullmatch(part) for part in written}
        unread = [part for part, found in values.items() if found is None]
        if unread:
            raise ValueError(f"no handle edit sets {unread[0]!r}")
        return HandleEdit(
            "set",
            {
                found["attribute"]: parse_given_value(found["value"])
                for found in values.values()
                if found
            },
        )
    if edit.startswith("clears the "):
        return HandleEdit(
            "clear", attributes=re.split(r", the | and the ", edit.removeprefix("clears the "))
        )
    if edit == "reads the component":
        return HandleEdit("read component")
    curve = _READ_CURVE.fullmatch(edit)
    if curve is not None:
        return HandleEdit("read curve", attributes=(curve["attribute"],))
    read = _READ.fullmatch(edit)
    if read is None:
        raise ValueError(f"no handle edit reads {edit!r}")
    return HandleEdit("read value", attributes=(read["attribute"],))


def _build_buses(buses: Sequence[str]) -> dict[str, object]:
    if len(buses) == 1:
        return {"bus": buses[0]}
    return {f"bus{port}": bus for port, bus in enumerate(buses)}
