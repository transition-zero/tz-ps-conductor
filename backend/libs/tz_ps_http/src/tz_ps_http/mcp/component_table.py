"""One component type's table as the Components tab of the UI exports it to CSV. The
UI's own rules are in ``frontend/src/features/components`` (``gridFields``, ``exportValue``)
and ``frontend/src/components/data-grid`` (``exportCell``, ``guardFormula``); change both
together."""

from __future__ import annotations

import math
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from decimal import Decimal
from typing import Any

from tz_ps_models import ComponentType, ParameterGroup, ParameterType

from tz_ps_http.schemas import ComponentOutputs

NAME_COLUMN = "name"
# A spreadsheet runs a cell that opens with one of these as a formula.
_FORMULA_START = re.compile(r"^'*[=+\-@\t\r\n]")
_PORT_NUMBER = re.compile(r"\d+")
_GROUP_ORDER: tuple[ParameterGroup | None, ...] = (*ParameterGroup, None)
# ECMAScript writes a number in full up to this many digits before the point.
_MAX_PLAIN_DIGITS = 21
# ECMAScript writes a number in full down to this many zeros after the point.
_MAX_LEADING_ZEROS = 5


def build_component_table(
    declared: ComponentType,
    bodies: Sequence[Mapping[str, Any]],
    input_lengths: Mapping[tuple[str, str], int],
    outputs: ComponentOutputs | None,
) -> list[list[str]]:
    """The header, then a row for each of ``bodies``. ``input_lengths`` holds the length
    of each input series by component name and attribute. ``outputs`` None is a version
    with no results, whose table holds no output column."""
    lengths = dict(input_lengths)
    input_keys = {key for body in bodies for key in body}
    input_keys.update(attribute for _, attribute in input_lengths)
    values: Mapping[str, Mapping[str, float]] = {}
    output_keys: set[str] | None = None
    if outputs is not None:
        values = outputs.values
        output_keys = {attribute for row in values.values() for attribute in row}
        for component, held in outputs.series.items():
            output_keys.update(held)
            lengths.update({(component, attribute): held[attribute] for attribute in held})
    columns = list_table_columns(declared, input_keys, output_keys)
    table = [columns]
    for body in bodies:
        name = body[NAME_COLUMN]
        held_values = {**body, **values.get(name, {})}
        table.append(
            [
                build_cell_text(name, None),
                *(
                    build_cell_text(held_values.get(column), lengths.get((name, column)))
                    for column in columns[1:]
                ),
            ]
        )
    return table


def list_table_columns(
    declared: ComponentType, input_keys: Collection[str], output_keys: Collection[str] | None
) -> list[str]:
    """``name``, then each input: the groups in their declared order, and in a group the
    ranked attributes by rank, then the rest as declared, each followed by the members
    of its port family that ``input_keys`` names. ``output_keys`` not None adds each
    output after the inputs, in the same order among themselves."""
    fields = [field for field in declared.parameter_types if field.name != NAME_COLUMN]
    inputs = [
        field
        for group in _GROUP_ORDER
        for field in _list_by_rank(fields, is_output=False)
        if field.group is group
    ]
    columns = [NAME_COLUMN, *_list_with_members(declared, inputs, input_keys)]
    if output_keys is not None:
        outputs = _list_by_rank(fields, is_output=True)
        columns += _list_with_members(declared, outputs, output_keys)
    return columns


def _list_by_rank(fields: Iterable[ParameterType], *, is_output: bool) -> list[ParameterType]:
    return sorted(
        (field for field in fields if field.is_output_field is is_output),
        key=lambda field: math.inf if field.default_rank is None else field.default_rank,
    )


def _list_with_members(
    declared: ComponentType, fields: list[ParameterType], keys: Collection[str]
) -> list[str]:
    declared_names = {field.name for field in declared.parameter_types}
    columns: list[str] = []
    for field in fields:
        columns.append(field.name)
        for family in declared.port_families:
            if family.base != field.name or family.input is field.is_output_field:
                continue
            pattern = re.compile(family.pattern)
            members = {key for key in keys if pattern.search(key) and key not in declared_names}
            columns += sorted(members, key=lambda key: _build_member_order(family.name, key))
    return columns


def _build_member_order(family_name: str, key: str) -> tuple[int, int, str]:
    """A port number sorts as a number, before any other suffix."""
    suffix = key.removeprefix(family_name)
    if _PORT_NUMBER.fullmatch(suffix):
        return 0, int(suffix), ""
    return 1, 0, suffix


def build_cell_text(value: Any, steps: int | None) -> str:
    """``steps`` is the length of the series the component holds for the attribute, or
    None where it holds none. A value the component does not hold is an empty cell, so a
    default is not written."""
    if steps is not None:
        return f"series · {steps}"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return f"'{value}" if _FORMULA_START.search(value) else value
    if isinstance(value, int | float):
        return build_number_text(value)
    if isinstance(value, Mapping | list):
        return f"curve · {len(value)} points"
    return ""


def build_number_text(number: float) -> str:
    """As ECMAScript writes a number, which is how the UI's export writes one."""
    if isinstance(number, int):
        return str(number)
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Infinity" if number > 0 else "-Infinity"
    if number == 0:
        return "0"
    sign, held, exponent = Decimal(repr(number)).as_tuple()
    assert isinstance(exponent, int)  # a finite number
    whole = "".join(map(str, held))
    digits = whole.rstrip("0")
    point = len(whole) + exponent
    return ("-" if sign else "") + _build_digits_text(digits, point)


def _build_digits_text(digits: str, point: int) -> str:
    """``point`` is how many of ``digits`` stand before the decimal point."""
    count = len(digits)
    if count <= point <= _MAX_PLAIN_DIGITS:
        return digits + "0" * (point - count)
    if 0 < point <= _MAX_PLAIN_DIGITS:
        return f"{digits[:point]}.{digits[point:]}"
    if -_MAX_LEADING_ZEROS <= point <= 0:
        return f"0.{'0' * -point}{digits}"
    power = point - 1
    fraction = f".{digits[1:]}" if count > 1 else ""
    return f"{digits[0]}{fraction}e{'+' if power >= 0 else '-'}{abs(power)}"
