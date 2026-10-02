from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from typing import Any, TypeAlias, TypeGuard

from tz_ps_models.errors import AttributeFailure, BreakpointOrderError
from tz_ps_models.types import ExtendedFloat

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str

CurvePoints: TypeAlias = Mapping[float, float] | Mapping[int, float] | Mapping[str, float]


def is_series_value(value: Any) -> TypeGuard[list[Any] | tuple[Any, ...]]:
    """A string or bytes is a scalar, never a series."""
    return isinstance(value, (list, tuple)) and not isinstance(value, (str, bytes))


def is_metadata_value(value: Any) -> bool:
    return isinstance(value, (bool, int, float, str))


def is_curve_value(value: Any) -> TypeGuard[Mapping[Any, Any]]:
    """A mapping of x coordinate to y value, which is how a caller writes a curve.

    A mapping means nothing else as a component attribute value, so the shape
    alone identifies it. Whether the attribute may hold one is a separate
    question, answered by ``ComponentModel.can_hold_curve``.
    """
    return isinstance(value, Mapping)


def normalise_extended_float(value: Any) -> Any:
    """Map a non-finite real number to its ExtendedFloat sentinel string.

    Recognises any value ``float()`` accepts (a Python ``float``, a NumPy scalar,
    or a coercible string like ``"inf"``/``"nan"``), because non-finite values
    left as ``float`` ``NaN``/``inf`` break round-trip equality and serialise to
    ``null``. Finite values and non-numeric inputs are returned unchanged (so a
    finite scalar keeps its original type and a bad value still fails validation).
    """
    try:
        number = float(value)
    except (TypeError, ValueError):
        return value
    if math.isnan(number):
        return "NaN"
    if number == math.inf:
        return "Infinity"
    if number == -math.inf:
        return "-Infinity"
    return value


def normalise_curve(
    value: Mapping[Any, Any], attribute: str
) -> tuple[tuple[float, ...], tuple[ExtendedFloat, ...]]:
    """Split a written curve into its x and y tuples, sorted by x.

    Sorted rather than taken in the order given: a JSON object's member order
    carries no meaning, so a proxy or a serializer may reorder one, and the
    order a curve arrives in must not decide whether it is valid. A repeated x
    survives the sort and ``Parameter`` refuses it.

    Keyed on x alone: sorting the pairs themselves compares the y values
    wherever two x values tie, which raises a raw ``TypeError`` when they are
    not all numbers.
    """
    items = list(value.items())
    x_values = _parse_x_coordinates(items, attribute)
    paired = sorted(zip(x_values, (y for _, y in items), strict=True), key=lambda pair: pair[0])
    return (
        tuple(x for x, _ in paired),
        tuple(normalise_extended_float(y) for _, y in paired),
    )


BREAKPOINT_PATTERN = r"[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?"
"""The spellings a curve's x coordinate may be written in, as a JSON object key.

Unanchored, because the published schema states this same grammar and each
dialect anchors it its own way: JSON Schema wraps it in ``^``/``$``, and this
module matches it whole. Python's own ``$`` would not do - it also matches
before a trailing newline, so ``"5\n"`` would read as 5.

``[0-9]`` rather than ``\d``, which in Python also matches a decimal digit in
another script: ``float("\u0661")`` is 1.0, so an Arabic-Indic one would be read
here and refused everywhere else.

``float`` alone is too generous for this: it reads surrounding whitespace, and
reads ``"1_0"`` as 10.0.
"""

_BREAKPOINT = re.compile(BREAKPOINT_PATTERN)


def _parse_x_coordinates(items: list[tuple[Any, Any]], attribute: str) -> tuple[float, ...]:
    try:
        return tuple(_parse_x_coordinate(x) for x, _ in items)
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"{attribute!r} is a curve whose x coordinates are not all numbers: "
            f"{[x for x, _ in items]}."
        ) from exc


def is_breakpoint(x: Any) -> bool:
    """Whether ``x`` is a curve x coordinate this package will read.

    A Python caller writes the key as a number and a JSON one has no choice but
    a string, so only the string spelling is held to the grammar.
    """
    if isinstance(x, str):
        return bool(_BREAKPOINT.fullmatch(x))
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _parse_x_coordinate(x: Any) -> float:
    if not is_breakpoint(x):
        raise ValueError(x)
    return float(x)


def normalise_series(value: Sequence[Any]) -> tuple[ExtendedFloat, ...]:
    return tuple(normalise_extended_float(item) for item in value)


def validate_written_breakpoints(attribute: str, curve: Mapping[Any, Any]) -> None:
    """Read a written curve's keys as written, before pydantic coerces them.

    When a curve's keys mix types, pydantic reads it as ``Mapping[float, float]``.
    That collapses two keys naming one breakpoint, and reads strings more loosely
    than the grammar the contract publishes. Pydantic keeps all-string keys as
    written, so this check is also what holds them to the grammar.
    """
    unreadable = [key for key in curve if not is_breakpoint(key)]
    if unreadable:
        raise ValueError(
            f"{attribute!r} is a curve whose x coordinates are not all numbers: {unreadable}."
        )
    seen: dict[float, Any] = {}
    for key in curve:
        x = float(key)
        if x in seen:
            raise BreakpointOrderError(
                f"{attribute!r} is a curve whose x coordinate {x} is written twice, "
                f"as {seen[x]!r} and {key!r}."
            )
        seen[x] = key


def build_mapping_failure(attribute: str) -> AttributeFailure:
    return AttributeFailure(
        attribute, "was given a mapping, which is a curve; write a curve with set_curve"
    )
