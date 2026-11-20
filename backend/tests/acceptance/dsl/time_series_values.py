from __future__ import annotations

import re

from tests.acceptance.drivers.interfaces import (
    GivenIndex,
    GivenSeries,
    ValueRefusal,
    ValueRefusalCause,
)
from tests.acceptance.dsl.component import parse_value

_GIVEN_SERIES = re.compile(
    r"a (?P<shape>Series|table) of (?P<values>.+?) over "
    r"(?P<index>the hours from (?P<first>.+)|positions|pairs|\".*\")"
)
_SINGLE = re.compile(r"the single value (?P<value>.+)")
_LABEL = re.compile(r'"([^"]*)"')

_COUNT = re.compile(
    r"the (?P<attribute>\w+) holds (?P<values>\d+) values? for (?P<snapshots>\d+) snapshots?"
)
_LABEL_DIFFERS = re.compile(
    r"the (?P<attribute>\w+)'s index names \"(?P<label>[^\"]*)\" at position (?P<position>\d+), "
    r"where the snapshot is \"(?P<snapshot>[^\"]*)\""
)
_FRAMEWORK = re.compile(r"the framework refuses the (?P<attribute>\w+)")
_CAUSES: dict[ValueRefusalCause, re.Pattern[str]] = {
    "index": re.compile(r"the (?P<attribute>\w+)'s index differs from the snapshots"),
    "no snapshots": re.compile(
        r"the (?P<attribute>\w+) is a Series before the network has snapshots"
    ),
    "not one series": re.compile(r"the (?P<attribute>\w+) is not one series"),
    "not snapshots": re.compile(r"the (?P<attribute>\w+)'s index is not snapshots"),
    "not series-capable": re.compile(r"the (?P<attribute>\w+) cannot vary over time"),
    "unknown": re.compile(r"the (?P<attribute>\w+) is not an attribute"),
    "curve": re.compile(r"the (?P<attribute>\w+) is a curve, which takes setting a curve"),
    "not a number": re.compile(r"the (?P<attribute>\w+) is not a number"),
}


def parse_given_value(text: str) -> object:
    """The modeller's words for a value a notebook builds: ``no values`` is an empty list,
    ``the single value 0.5`` a list of one, ``a Series of 0.1, 0.4 over "t0", "t1"`` a
    Series, ``a table of ...`` a table, and anything else as ``parse_value`` reads it. A
    Series is indexed ``over`` its labels, ``the hours from 2030-01-01 00:00``,
    ``positions`` or ``pairs``."""
    if text == "no values":
        return []
    single = _SINGLE.fullmatch(text)
    if single is not None:
        return [parse_value(single["value"])]
    given = _GIVEN_SERIES.fullmatch(text)
    if given is None:
        return parse_value(text)
    values = tuple(parse_value(value) for value in given["values"].split(", "))
    index, labels = _parse_index(given["index"], given["first"])
    return GivenSeries(values, index, labels, is_table=given["shape"] == "table")


def _parse_index(text: str, first: str | None) -> tuple[GivenIndex, tuple[str, ...]]:
    if first is not None:
        return "hours", (first,)
    if text == "positions":
        return "positions", ()
    if text == "pairs":
        return "pairs", ()
    return "labels", tuple(_LABEL.findall(text))


def parse_value_refusals(text: str) -> list[ValueRefusal]:
    """``text`` is each refusal in the modeller's words, joined by ``, and because``."""
    return [_parse_value_refusal(reason) for reason in text.split(", and because ")]


def _parse_value_refusal(reason: str) -> ValueRefusal:
    count = _COUNT.fullmatch(reason)
    if count is not None:
        return ValueRefusal(
            count["attribute"], "count", counts=(int(count["values"]), int(count["snapshots"]))
        )
    differs = _LABEL_DIFFERS.fullmatch(reason)
    if differs is not None:
        return ValueRefusal(
            differs["attribute"],
            "index",
            label=(differs["label"], int(differs["position"]), differs["snapshot"]),
        )
    framework = _FRAMEWORK.fullmatch(reason)
    if framework is not None:
        return ValueRefusal(framework["attribute"], "framework")
    for cause, pattern in _CAUSES.items():
        found = pattern.fullmatch(reason)
        if found is not None:
            return ValueRefusal(found["attribute"], cause)
    raise ValueError(f"no refusal reads {reason!r}")
