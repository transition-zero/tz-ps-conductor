import math
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from typing import Any

from tests.acceptance.drivers.interfaces import (
    CellDimension,
    ConstraintNumbers,
    ConstraintRow,
    GlobalConstraintNumbers,
)

_TOLERANCE = 1e-3

ConstraintResult = Mapping[str, Any]
"""One constraint's result in the shape the results route answers."""


def find_constraint(results: Sequence[ConstraintResult], name: str) -> ConstraintResult:
    found = [result for result in results if result["name"] == name]
    if len(found) != 1:
        raise AssertionError(f"expected one result for constraint {name!r}, found {results}")
    return found[0]


def confirm_not_binding(result: ConstraintResult) -> None:
    if result["binding"] is not False:
        raise AssertionError(f"expected constraint {result['name']!r} not binding, found {result}")


def confirm_dual(result: ConstraintResult) -> None:
    if not _is_finite(result["dual"]):
        raise AssertionError(f"expected a finite dual, found {result}")


def confirm_value(result: ConstraintResult, value: float, slack: float) -> None:
    if not (_is_close(result["value"], value) and _is_close(result["slack"], slack)):
        raise AssertionError(f"expected a value of {value} and a slack of {slack}, found {result}")


def confirm_slack_below(result: ConstraintResult, bound: float) -> None:
    held = result["value"]
    if not (_is_finite(held) and held > 0.0 and _is_close(result["slack"], bound - held)):
        raise AssertionError(
            f"expected a value above 0 and a slack of {bound} less it, found {result}"
        )


def confirm_value_in_each_snapshot(
    result: ConstraintResult, value: float, slack: float, snapshots: int
) -> None:
    values = _read_only_row(result, "value")
    slacks = _read_only_row(result, "slack")
    if not (
        len(values) == len(slacks) == snapshots
        and all(_is_close(held, value) for held in values)
        and all(_is_close(held, slack) for held in slacks)
    ):
        raise AssertionError(
            f"expected a value of {value} and a slack of {slack} in each of {snapshots} "
            f"snapshots, found {result}"
        )


def confirm_binding_in(result: ConstraintResult, binding: int, snapshots: int) -> None:
    cells = result["binding"]
    flags = _read_only_row(result, "binding")
    duals = _read_only_row(result, "dual")
    if not (
        list(cells["dimensions"]) == ["time"]
        and len(flags) == snapshots
        and all(flag in (0, 1) for flag in flags)
        and sum(flags) == binding
        and cells["rows"][0]["total"] == binding
        and len(duals) == snapshots
        and all(_is_finite(dual) for dual in duals)
    ):
        raise AssertionError(
            f"expected binding in {binding} of {snapshots} snapshots, with a dual in each, "
            f"found {result}"
        )


def confirm_without_cells(result: ConstraintResult) -> None:
    cells = result["binding"]
    if not (
        isinstance(cells, Mapping)
        and not cells["dimensions"]
        and not cells["rows"]
        and (result["value"], result["slack"], result["dual"]) == (None, None, None)
    ):
        raise AssertionError(f"expected no cells, and no value, slack or dual, found {result}")


def confirm_numbers(
    results: Sequence[ConstraintResult],
    expected: Sequence[ConstraintNumbers] | Sequence[GlobalConstraintNumbers],
) -> None:
    """``results`` hold exactly ``expected``, in order, each number within the tolerance."""
    wanted = [asdict(numbers) for numbers in expected]
    if len(results) != len(wanted) or not all(
        _is_same_numbers(found, held) for found, held in zip(results, wanted, strict=True)
    ):
        raise AssertionError(f"expected the constraints {wanted}, found {list(results)}")


def confirm_cells(
    result: ConstraintResult, dimensions: Sequence[CellDimension], rows: Mapping[str, ConstraintRow]
) -> None:
    for field, row in rows.items():
        cells = result[field]
        if not (
            isinstance(cells, Mapping)
            and list(cells["dimensions"]) == list(dimensions)
            and len(cells["rows"]) == 1
            and _is_same_row(cells["rows"][0], row)
        ):
            raise AssertionError(
                f"expected {field} of constraint {result['name']!r} over {list(dimensions)} "
                f"to hold only {row}, found {result}"
            )


def _is_same_numbers(found: ConstraintResult, expected: Mapping[str, Any]) -> bool:
    return found.keys() == expected.keys() and all(
        _is_same_number(found[key], held) for key, held in expected.items()
    )


def _is_same_number(found: object, expected: object) -> bool:
    if isinstance(expected, float) and not isinstance(found, bool):
        return _is_close(found, expected)
    return found == expected


def _is_same_row(found: Mapping[str, Any], expected: ConstraintRow) -> bool:
    component = (
        None
        if found["component_type"] is None and found["component"] is None
        else (found["component_type"], found["component"])
    )
    values = found["values"]
    if expected.values is None or values is None:
        is_same_values = expected.values is values
    else:
        is_same_values = len(values) == len(expected.values) and all(
            held is None if wanted is None else _is_close(held, wanted)
            for held, wanted in zip(values, expected.values, strict=True)
        )
    return (
        component == expected.component
        and _is_close(found["total"], expected.total)
        and is_same_values
    )


def _read_only_row(result: ConstraintResult, field: str) -> list[Any]:
    cells = result[field]
    if not isinstance(cells, Mapping) or len(cells["rows"]) != 1:
        raise AssertionError(f"expected one row of {field} by cell, found {result}")
    values = cells["rows"][0]["values"]
    return [] if values is None else list(values)


def _is_finite(value: object) -> bool:
    return isinstance(value, int | float) and math.isfinite(value)


def _is_close(found: object, expected: float) -> bool:
    return (
        isinstance(found, int | float)
        and math.isfinite(found)
        and math.isclose(found, expected, abs_tol=_TOLERANCE)
    )
