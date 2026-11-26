from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    SeriesChangeRefusal,
    SeriesDriver,
    SeriesKey,
    SeriesNarrowing,
    SeriesRefusal,
    SnapshotWindow,
    VersionChoice,
)
from tests.acceptance.dsl.component import COMPONENT_TYPES

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_VERSIONS: Mapping[str, VersionChoice] = {
    "the network's current version": "current",
    "the version before its last change": "before last change",
    "a version the network does not hold": "missing",
    "the version noted": "noted",
}
_REFUSALS: Mapping[str, SeriesRefusal] = {
    "version": "version",
    "network": "network",
    "series": "series",
    "component": "component",
    "results": "results",
}
_NO_SERIES = "no series"
_ABSENT_COMPONENT = "a component the network does not hold"
_ABSENT_NAME = "ghost"
_EVERY_SNAPSHOT = "every snapshot"
_ONE_SNAPSHOT = re.compile(r"(?P<position>\d+)(?:st|nd|rd|th) snapshot only")
_FROM_SNAPSHOT = re.compile(r"snapshots from the (?P<position>\d+)(?:st|nd|rd|th)")
_HELD = re.compile(r'the (?P<attribute>\w+) of (?P<component_type>tech node|\w+) "(?P<name>[^"]+)"')
_NAMED = re.compile(r'(?P<component_type>tech node|\w+) "(?P<name>[^"]+)"')
_QUOTED = re.compile(r'"([^"]*)"')
_TYPES_ONLY = re.compile(r"the (?P<plural>\w+)")
_ATTRIBUTES_ONLY = re.compile(r"the (?P<attributes>\w+(?: and \w+)*) series")
_ONE_SERIES = re.compile(
    r'the (?P<attribute>\w+) series of (?P<component_type>tech node|\w+) "(?P<name>[^"]+)"'
)
_GAP_AT = 2
_INFINITY_AT = 1
_NAMED_SERIES = r'the (?P<attribute>\w+) of (?P<component_type>tech node|\w+) "(?P<name>[^"]+)"'
_VALUE = r"[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|NaN|Infinity)"
_SET = re.compile(rf"{_NAMED_SERIES} to (?P<values>{_VALUE}(?:, {_VALUE})*)")
_JOINED = " and "
_NAMED_ONE = re.compile(_NAMED_SERIES)
_NOTHING = "nothing"
_CHANGE_REFUSALS: Mapping[str, SeriesChangeRefusal] = {
    "the network holds no such component": SeriesChangeRefusal("not a component"),
    "it cannot vary over time": SeriesChangeRefusal("cannot vary"),
}
_WRONG_LENGTH = re.compile(r"it holds (?P<length>\d+) values? for (?P<snapshots>\d+) snapshots?")


class SeriesDsl:
    """Holds the series the scenario's Given lines set, which are what a read expects."""

    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._set: dict[SeriesKey, list[float]] = {}
        self._asked: tuple[str, str, list[str]] = ("", "", [])

    @property
    def _driver(self) -> SeriesDriver:
        return self._root.drivers.series

    @property
    def _network(self) -> tuple[str, str]:
        return self._root.project.name, self._root.project.network_name

    @property
    def _snapshots(self) -> Sequence[str]:
        return self._root.network.snapshots

    def has_series(
        self, component_type: str, name: str, attributes: Sequence[str], *, gaps: bool = False
    ) -> None:
        """Each series holds values of its own, so a read that mixes two up fails."""
        held_type = COMPONENT_TYPES[component_type]
        for attribute in attributes:
            start = len(self._set) + 1
            values = [start + 0.25 * index for index in range(len(self._snapshots))]
            if gaps:
                values[_INFINITY_AT] = math.inf
                values[_GAP_AT] = math.nan
            self._root.drivers.network.has_series(held_type, name, attribute, values)
            self._set[(held_type, name, attribute)] = values

    def note_version(self) -> None:
        self._driver.note_version(*self._network)

    def read(
        self,
        narrowing: str | None = None,
        version: str | None = None,
        window: str | None = None,
        network: str | None = None,
        *,
        of_outputs: bool = False,
    ) -> None:
        self._driver.read(
            *self._find_network(network),
            _parse_narrowing(narrowing),
            _parse_version(version),
            self._parse_window(window),
            of_outputs=of_outputs,
        )

    def read_one(
        self,
        component_type: str,
        name: str,
        attribute: str,
        version: str | None = None,
        window: str | None = None,
        *,
        of_outputs: bool = False,
    ) -> None:
        self._driver.read_one(
            *self._network,
            (COMPONENT_TYPES[component_type], name, attribute),
            _parse_version(version),
            self._parse_window(window),
            of_outputs=of_outputs,
        )

    def list_series(
        self, narrowing: str | None = None, version: str | None = None, network: str | None = None
    ) -> None:
        self._driver.list_series(
            *self._find_network(network), _parse_narrowing(narrowing), _parse_version(version)
        )

    def download_sheet(
        self,
        component_type: str,
        names: str,
        attribute: str,
        version: str | None = None,
        network: str | None = None,
    ) -> None:
        """``component_type`` is plural, as ``generators``, and ``names`` quotes each name."""
        held_type = _parse_plural_type(component_type)
        components = _QUOTED.findall(names)
        self._asked = (held_type, attribute, components)
        self._driver.download_sheet(
            *self._find_network(network),
            held_type,
            attribute,
            components,
            _parse_version(version),
        )

    @property
    def _sheet_attribute(self) -> str:
        return self._asked[1]

    def confirm_read(self, window: str) -> None:
        start, stop = self._find_bounds(window)
        self._driver.confirm_read(
            {key: values[start:stop] for key, values in self._set.items()},
            self._snapshots[start:stop],
        )

    def confirm_read_holds_only(self, held: str, *, as_set: bool = False) -> None:
        keys = _parse_held(held)
        if not as_set:
            self._driver.confirm_read_holds_only(keys)
            return
        self._driver.confirm_read({key: self._set[key] for key in keys}, self._snapshots)

    def confirm_read_one(self, values: Sequence[float], snapshots: Sequence[str]) -> None:
        self._driver.confirm_read_one(values, snapshots)

    def confirm_listed(self) -> None:
        self._driver.confirm_listed(dict.fromkeys(self._set, len(self._snapshots)))

    def confirm_listed_only(self, held: str) -> None:
        self._driver.confirm_listed_only(_parse_held(held))

    def confirm_version(self, version: str) -> None:
        self._driver.confirm_version(_VERSIONS[version])

    def confirm_refused(self, thing: str) -> None:
        self._driver.confirm_refused(_REFUSALS[thing])

    def confirm_sheet_columns(self, component_type: str, names: str) -> None:
        held_type = _parse_plural_type(component_type)
        self._driver.confirm_sheet(
            {
                name: self._set[(held_type, name, self._sheet_attribute)]
                for name in _QUOTED.findall(names)
            },
            self._snapshots,
        )

    def confirm_sheet(self, snapshots: Sequence[str]) -> None:
        """The columns are those of the components asked for that hold the series set."""
        held_type, attribute, names = self._asked
        self._driver.confirm_sheet(
            {
                name: self._set[(held_type, name, attribute)]
                for name in names
                if (held_type, name, attribute) in self._set
            },
            snapshots,
        )

    def confirm_sheet_empty(self, snapshots: Sequence[str]) -> None:
        self._driver.confirm_sheet({}, snapshots)

    def confirm_sheet_guards(self, texts: str) -> None:
        self._driver.confirm_sheet_guards(_QUOTED.findall(texts))

    def sets(self, series: str) -> None:
        """``series`` names each series and its values, as ``the p_set of load "demand" to
        30, 20 and the p_max_pu of generator "gas" to 1, 0.5``."""
        self._driver.sets(*self._network, _parse_sets(series))

    def clears(
        self, component_type: str, name: str, attribute: str, *, as_empty: bool = False
    ) -> None:
        self._driver.clears(
            *self._network, (COMPONENT_TYPES[component_type], name, attribute), as_empty=as_empty
        )

    def confirm_values(
        self, component_type: str, name: str, attribute: str, values: Sequence[float] | None
    ) -> None:
        """None checks that the network holds no such series."""
        self._root.drivers.network.confirm_series(
            *self._network, (COMPONENT_TYPES[component_type], name, attribute), values
        )

    def confirm_new_version(self) -> None:
        self._driver.confirm_new_version()

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_changed(self, changed: str, unchanged: str) -> None:
        self._driver.confirm_changed(_parse_named(changed), _parse_named(unchanged))

    def confirm_change_refused(
        self, component_type: str, name: str, attribute: str, reason: str
    ) -> None:
        self._driver.confirm_change_refused(
            (COMPONENT_TYPES[component_type], name, attribute), _parse_change_refusal(reason)
        )

    def _find_network(self, network: str | None) -> tuple[str, str]:
        if network is None:
            return self._network
        return self._root.project.name, network

    def _parse_window(self, window: str | None) -> SnapshotWindow | None:
        if window is None or window == _EVERY_SNAPSHOT:
            return None
        one = _ONE_SNAPSHOT.fullmatch(window)
        if one is not None:
            return (int(one["position"]) - 1, 1)
        start = _FROM_SNAPSHOT.fullmatch(window)
        if start is None:
            raise ValueError(f"no window of snapshots is known as {window!r}")
        return (int(start["position"]) - 1, None)

    def _find_bounds(self, window: str) -> tuple[int, int]:
        chosen = self._parse_window(window.removeprefix("the "))
        count = len(self._snapshots)
        if chosen is None:
            return 0, count
        start, length = chosen
        stop = count if length is None else min(start + length, count)
        return min(start, count), max(min(start, count), stop)


def _parse_version(version: str | None) -> VersionChoice | None:
    return None if version is None else _VERSIONS[version]


def _parse_plural_type(component_type: str) -> str:
    return COMPONENT_TYPES[component_type.removesuffix("s")]


def _parse_narrowing(narrowing: str | None) -> SeriesNarrowing:
    if narrowing is None:
        return SeriesNarrowing()
    if narrowing == _ABSENT_COMPONENT:
        return SeriesNarrowing(components=(_ABSENT_NAME,))
    one = _ONE_SERIES.fullmatch(narrowing)
    if one is not None:
        return SeriesNarrowing(
            (COMPONENT_TYPES[one["component_type"]],), (one["attribute"],), (one["name"],)
        )
    attributes = _ATTRIBUTES_ONLY.fullmatch(narrowing)
    if attributes is not None:
        return SeriesNarrowing(attributes=tuple(attributes["attributes"].split(" and ")))
    types = _TYPES_ONLY.fullmatch(narrowing)
    if types is not None:
        return SeriesNarrowing(component_types=(_parse_plural_type(types["plural"]),))
    named = [found["name"] for found in _NAMED.finditer(narrowing)]
    if not named:
        raise ValueError(f"no narrowing of the series is known as {narrowing!r}")
    return SeriesNarrowing(components=tuple(named))


def _parse_sets(series: str) -> dict[SeriesKey, list[float]]:
    found: dict[SeriesKey, list[float]] = {}
    position = 0
    while True:
        one = _SET.match(series, position)
        if one is None:
            raise ValueError(f"{series!r} names no series set at {series[position:]!r}")
        key = (COMPONENT_TYPES[one["component_type"]], one["name"], one["attribute"])
        found[key] = _parse_values(one["values"])
        position = one.end()
        if position == len(series):
            return found
        if not series.startswith(_JOINED, position):
            raise ValueError(f"{series!r} names no series set at {series[position:]!r}")
        position += len(_JOINED)


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


def _parse_named(named: str) -> list[SeriesKey]:
    if named == _NOTHING:
        return []
    found = [
        (COMPONENT_TYPES[one["component_type"]], one["name"], one["attribute"])
        for one in _NAMED_ONE.finditer(named)
    ]
    if not found:
        raise ValueError(f"no series is named in {named!r}")
    return found


def _parse_change_refusal(reason: str) -> SeriesChangeRefusal:
    known = _CHANGE_REFUSALS.get(reason)
    if known is not None:
        return known
    wrong = _WRONG_LENGTH.fullmatch(reason)
    if wrong is None:
        raise ValueError(f"no refusal of a series change is known as {reason!r}")
    return SeriesChangeRefusal("wrong length", int(wrong["length"]), int(wrong["snapshots"]))


def _parse_held(held: str) -> list[SeriesKey]:
    if held == _NO_SERIES:
        return []
    return [
        (COMPONENT_TYPES[found["component_type"]], found["name"], found["attribute"])
        for found in _HELD.finditer(held)
    ]
