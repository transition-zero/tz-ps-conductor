from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, NamedTuple, TypeAlias, TypeGuard

import numpy as np
import numpy.typing as npt

from tz_ps_models.errors import (
    AttributeFailure,
    BreakpointOrderError,
    StructuredTimestepsError,
)
from tz_ps_models.float_array import FloatArrayLike, build_float_array
from tz_ps_models.types import validate_storable_text

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str

CurvePoints: TypeAlias = Mapping[float, float] | Mapping[int, float] | Mapping[str, float]


def is_series_value(value: Any) -> TypeGuard[list[Any] | tuple[Any, ...] | npt.NDArray[Any]]:
    return isinstance(value, (list, tuple, np.ndarray))


def is_metadata_value(value: Any) -> bool:
    return isinstance(value, (bool, int, float, str))


def validate_storable_metadata(name: str, value: object) -> None:
    validate_storable_text(name)
    if isinstance(value, str):
        validate_storable_text(value)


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
) -> tuple[npt.NDArray[np.float64], npt.NDArray[Any]]:
    """Split a written curve into its x and y arrays, sorted by x. The y values are kept
    as written, for ``Parameter`` to refuse one that is not a number.

    Sorted rather than taken in the order given: a JSON object's member order
    carries no meaning, so a proxy or a serializer may reorder one, and the
    order a curve arrives in must not decide whether it is valid. A repeated x
    survives the sort and ``Parameter`` refuses it.
    """
    items = list(value.items())
    x_values = np.array(_parse_x_coordinates(items, attribute), dtype=np.float64)
    y_values = np.array([y for _, y in items], dtype=object)
    order = np.argsort(x_values, kind="stable")
    return x_values[order], y_values[order]


BREAKPOINT_PATTERN = r"[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?"
r"""The spellings a curve's x coordinate may be written in, as a JSON object key.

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


def normalise_series(value: FloatArrayLike) -> npt.NDArray[np.float64]:
    return build_float_array(value)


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


_NOT_ONE_TIMESTEP = "rather than one timestep"


def _build_label_part(part: Any) -> str:
    """One part of a structured label, in the words one timestep takes. A part that is no
    timestep is named for what it is instead."""
    if part is None:
        return "nothing"
    try:
        return normalise_timestep(part)
    except StructuredTimestepsError:
        return "another label of several parts"
    except ValueError:
        return "a part no timestep can hold"


def _build_structured_label_text(label: tuple[Any, ...]) -> str:
    written = ", ".join(_build_label_part(part) for part in label)
    return f"the time axis holds ({written}), which is several labels {_NOT_ONE_TIMESTEP}"


def _build_unwritable_label_text() -> str:
    # A list, a mapping, a set or an array has no order this can write one part at a time.
    return f"the time axis holds a label of several parts {_NOT_ONE_TIMESTEP}"


def normalise_timestep(item: Any) -> str:
    """Canonicalise one timestep to its string value.

    A ``None`` timestep is rejected (never coerced to ``"None"``); a tuple is
    a MultiIndex timestep and is refused with ``StructuredTimestepsError``, as any
    other structured label is; a string is kept verbatim; a
    ``datetime`` (a pandas ``Timestamp`` is one) is written as pandas writes it to
    a CSV, ``2013-01-01 00:00:00``, keeping any fraction and zone that form shows;
    another value with an ``isoformat`` (a ``date``) becomes its ``isoformat()``;
    an integer-valued number is normalised to its integer form (so ``1`` and
    ``1.0`` agree); any other scalar becomes ``str(item)``.

    Canonicalisation is by representation: framework-neutral (no pandas
    import), so two representations of the *same* datetime that differ in what
    they expose (e.g. a pandas ``Timestamp`` vs a bare ``numpy.datetime64``)
    can produce different strings. Callers pass a consistent representation;
    the PyPSA adapter does so by handing pandas ``Timestamp`` values.
    """
    if item is None:
        raise ValueError("a timestep must not be None")
    if isinstance(item, tuple):
        raise StructuredTimestepsError(_build_structured_label_text(item))
    if isinstance(item, str):
        return item
    if isinstance(item, datetime):
        return item.isoformat(sep=" ")
    isoformat = getattr(item, "isoformat", None)
    if callable(isoformat):
        try:
            converted = isoformat()
        except TypeError as exc:
            raise ValueError(
                f"timestep {item!r} has an isoformat() that cannot be called without arguments"
            ) from exc
        if not isinstance(converted, str):
            raise ValueError(f"timestep {item!r} isoformat() did not return a string")
        return converted
    if hasattr(item, "__iter__"):
        # A scalar reaches str() with a stable representation; a structured
        # timestep (list, dict, set, array, bytes) would be stringified to an
        # unstable repr, so reject it rather than silently coerce.
        raise StructuredTimestepsError(_build_unwritable_label_text())
    # Normalise an integer-valued float so 1.0 and 1 canonicalise alike.
    # ``bool`` is an ``int`` subclass (not ``float``), so True/False are
    # unaffected and reach str() below.
    if isinstance(item, float) and item.is_integer():
        return str(int(item))
    return str(item)


class Accepted(NamedTuple):
    value: object


class Refusal(NamedTuple):
    failure: AttributeFailure
    wrong_count: bool = False


def is_indexed_series(value: object) -> bool:
    """A pandas Series by its shape, so that this package imports no pandas."""
    return (
        not isinstance(value, (list, tuple, Mapping, str, bytes))
        and _has_data_index(value)
        and getattr(value, "ndim", None) == 1
    )


def _has_data_index(value: object) -> bool:
    return hasattr(value, "index") and not callable(value.index)


def build_written_value(
    value: object, attribute: str, timesteps: tuple[str, ...]
) -> Accepted | Refusal:
    """A value ready to assign, or the refusal that explains why it cannot be.

    A list or tuple is read by position and its count is checked once the timesteps
    are known. A Series is read by its index, which must name the timesteps in order.
    """
    if is_curve_value(value):
        return Refusal(build_mapping_failure(attribute))
    if _has_data_index(value):
        if not is_indexed_series(value):
            return Refusal(AttributeFailure(attribute, "is not a one-dimensional series"))
        return _build_indexed_series_value(value, attribute, timesteps)
    if is_series_value(value) and timesteps and len(value) != len(timesteps):
        return _build_wrong_count_refusal(attribute, len(value), len(timesteps))
    return Accepted(value)


def _build_wrong_count_refusal(attribute: str, value_count: int, timestep_count: int) -> Refusal:
    counts = (
        f"{_build_count_text(value_count, 'value')} "
        f"for {_build_count_text(timestep_count, 'timestep')}"
    )
    return Refusal(AttributeFailure(attribute, f"has {counts}"), wrong_count=True)


def _build_count_text(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def _build_indexed_series_value(
    series: Any, attribute: str, timesteps: tuple[str, ...]
) -> Accepted | Refusal:
    if not timesteps:
        return Refusal(
            AttributeFailure(
                attribute, "is a Series, which needs the network's timesteps set first"
            )
        )
    if len(series) != len(timesteps):
        return _build_wrong_count_refusal(attribute, len(series), len(timesteps))
    try:
        labels = tuple(normalise_timestep(label) for label in series.index)
    except ValueError as error:
        return Refusal(AttributeFailure(attribute, f"has an index that is not a timestep: {error}"))
    position = find_unmatched_timestep(labels, timesteps)
    if position is not None:
        return Refusal(
            AttributeFailure(
                attribute,
                f"has an index label {labels[position]!r} at position {position}, "
                f"where the network's timestep is {timesteps[position]!r}",
            )
        )
    return Accepted(np.asarray(series))


_DATE_TIME = re.compile(
    r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?"
)


def _build_timestep_key(label: str) -> tuple[str, ...]:
    match = _DATE_TIME.fullmatch(label)
    if match is None:
        return (label,)
    date, minute, second, fraction, zone = match.groups()
    if zone == "Z":
        zone = "+00:00"
    elif zone is not None and ":" not in zone:
        zone = f"{zone[:3]}:{zone[3:]}"
    return (date, minute, second or "00", (fraction or "").rstrip("0"), zone or "")


def find_unmatched_timestep(labels: Sequence[str], timesteps: Sequence[str]) -> int | None:
    """The first position at which two equally long axes name different timesteps.

    Two labels name the same timestep when their text is equal, or when both read as
    the same date and time: ``T`` or a space, with or without zero seconds or fraction.
    A label that is not a date and time matches only its own text.
    """
    for position, (label, timestep) in enumerate(zip(labels, timesteps, strict=True)):
        if label != timestep and _build_timestep_key(label) != _build_timestep_key(timestep):
            return position
    return None
