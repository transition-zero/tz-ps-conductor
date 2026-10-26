from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from typing import Annotated, Any, TypeAlias

import numpy as np
import numpy.typing as npt
from pydantic import (
    GetCoreSchemaHandler,
    SerializationInfo,
    TypeAdapter,
    ValidatorFunctionWrapHandler,
)
from pydantic_core import core_schema

NON_FINITE_BY_SPELLING: Mapping[str, float] = {
    "NaN": math.nan,
    "Infinity": math.inf,
    "-Infinity": -math.inf,
}
"""How JSON spells a number no JSON number can hold, as ``ExtendedFloat`` publishes it."""


def build_float_array(values: object) -> npt.NDArray[np.float64]:
    """Raises a ``ValidationError`` that names the first item that is not a number."""
    return _FLOAT_ARRAY.validate_python(values)


def build_empty_float_array() -> npt.NDArray[np.float64]:
    return build_float_array(())


def _validate_float_array(
    values: object, validate_numbers: ValidatorFunctionWrapHandler
) -> npt.NDArray[np.float64]:
    """A read-only float64 copy of ``values``. A JSON ``null`` reads as NaN, as the readers of
    a stored series accept it."""
    try:
        array = _build_real_float_array(values)
    except (TypeError, ValueError):
        # numpy does not say which item it refused, and pydantic does.
        numbers = validate_numbers(np.asarray(values, dtype=object).tolist())
        array = np.array(numbers, dtype=np.float64)
    if array.ndim != 1:
        raise ValueError(f"values must be one-dimensional, and these have {array.ndim} dimensions")
    array.flags.writeable = False
    return array


def _build_real_float_array(values: object) -> npt.NDArray[np.float64]:
    # numpy casts a complex array to float64 by dropping the imaginary part, with only a warning.
    if getattr(getattr(values, "dtype", None), "kind", None) == "c":
        raise TypeError("a complex number has no float64 form")
    return np.array(values, dtype=np.float64)


def set_arrays_read_only(values: Iterable[object]) -> None:
    """A copy, a deep copy and an unpickled array are writeable whatever the original was."""
    for value in values:
        if isinstance(value, np.ndarray):
            value.flags.writeable = False


def serialize_json_numbers(array: npt.NDArray[np.float64]) -> list[float | str]:
    listed: list[float | str] = array.tolist()
    for position in np.flatnonzero(~np.isfinite(array)).tolist():
        listed[position] = _serialize_non_finite_number(float(array[position]))
    return listed


def set_non_finite_spellings(dumped: dict[str, Any], held: Mapping[str, object]) -> None:
    """``dumped`` is a JSON dump of ``held``, where pydantic wrote each non-finite number as
    ``null``."""
    for key, value in held.items():
        if key in dumped and isinstance(value, float) and not math.isfinite(value):
            dumped[key] = _serialize_non_finite_number(value)


def serialize_json_number(value: object) -> object:
    if isinstance(value, float) and not math.isfinite(value):
        return _serialize_non_finite_number(value)
    return value


def _serialize_non_finite_number(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    return "Infinity" if value > 0 else "-Infinity"


def normalise_metadata_value(value: Any) -> Any:
    """A slot that holds a number or text reads the three spellings as numbers."""
    if isinstance(value, str) and value in NON_FINITE_BY_SPELLING:
        return NON_FINITE_BY_SPELLING[value]
    return value


def is_same_value(left: object, right: object) -> bool:
    """NaN equals NaN and -0.0 equals 0.0, in an array, a number or a mapping of them."""
    if isinstance(left, np.ndarray) or isinstance(right, np.ndarray):
        return (
            isinstance(left, np.ndarray)
            and isinstance(right, np.ndarray)
            and bool(np.array_equal(left, right, equal_nan=True))
        )
    if isinstance(left, Mapping) and isinstance(right, Mapping):
        return left.keys() == right.keys() and all(
            is_same_value(value, right[key]) for key, value in left.items()
        )
    if _is_nan(left) and _is_nan(right):
        return True
    return bool(left == right)


def _is_nan(value: object) -> bool:
    return isinstance(value, float) and math.isnan(value)


def _serialize_float_array(
    array: npt.NDArray[np.float64], info: SerializationInfo
) -> npt.NDArray[np.float64] | list[float | str]:
    if info.mode_is_json():
        return serialize_json_numbers(array)
    return array


class _FloatArraySchema:
    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: Any, handler: GetCoreSchemaHandler
    ) -> core_schema.CoreSchema:
        return core_schema.no_info_wrap_validator_function(
            _validate_float_array,
            core_schema.list_schema(core_schema.float_schema()),
            serialization=core_schema.plain_serializer_function_ser_schema(
                _serialize_float_array, info_arg=True
            ),
        )


FloatArrayLike: TypeAlias = Sequence[object] | npt.ArrayLike
"""What a caller may write where a ``FloatArray`` is held; the validator refuses an item that
is not a number."""

FloatArray: TypeAlias = Annotated[npt.NDArray[np.float64], _FloatArraySchema]
"""A field holding many numbers: a read-only float64 copy of what was written, which JSON
spells as a list with each non-finite number as a string of ``NON_FINITE_BY_SPELLING``."""

_FLOAT_ARRAY: TypeAdapter[npt.NDArray[np.float64]] = TypeAdapter(FloatArray)
