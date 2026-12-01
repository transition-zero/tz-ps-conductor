"""The rows in one version (design section 5): a keyframe's rows, plus the rows the
versions of a segment added, less the rows they removed."""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence, Set
from typing import Any, NamedTuple

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Float,
    Integer,
    Row,
    Select,
    Subquery,
    Table,
    Text,
    and_,
    any_,
    case,
    exists,
    func,
    literal,
    literal_column,
    null,
    or_,
    select,
    true,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.sql.functions import Function
from sqlalchemy.sql.selectable import TableValuedAlias
from sqlalchemy.types import NullType
from tz_ps_models import ComponentKey, SeriesAggregate, TypeColumns

from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import (
    COMPONENT_COUNT,
    KEYFRAME_NUMBER,
    NETWORK_CREATED_AT,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import (
    COMPONENT,
    COMPONENT_REMOVAL,
    KEYFRAME,
    KEYFRAME_COMPONENT,
    KEYFRAME_VALUE,
    NETWORK,
    VALUE,
    VALUE_REMOVAL,
    VERSION,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._values import SCALAR, SERIES


class Lineage(NamedTuple):
    """The bound values of one version, or the columns of a correlated ``version`` row."""

    network_id: ColumnElement[int]
    keyframe_id: ColumnElement[int]
    ancestors: ColumnElement[list[int]]
    keyframe_number: ColumnElement[int]


class LineageTable(NamedTuple):
    """A lineage table with its removals and its keyframe rows."""

    rows: Table
    removals: Table
    keyframe_rows: Table


COMPONENTS = LineageTable(COMPONENT, COMPONENT_REMOVAL, KEYFRAME_COMPONENT)
VALUES = LineageTable(VALUE, VALUE_REMOVAL, KEYFRAME_VALUE)

VERSION_ROW_LINEAGE = Lineage(
    VERSION.c.network_id,
    VERSION.c.keyframe_id,
    VERSION.c.ancestors,
    select(KEYFRAME.c.version_number)
    .where(KEYFRAME.c.keyframe_id == VERSION.c.keyframe_id)
    .correlate(VERSION)
    .scalar_subquery(),
)


class VersionAt(NamedTuple):
    row: Row[Any]
    lineage: Lineage


async def find_version(
    connection: AsyncConnection, network_id: int, version_number: int
) -> VersionAt | None:
    statement = (
        select(
            VERSION,
            NETWORK.c.current_version_number,
            NETWORK.c.created_at.label(NETWORK_CREATED_AT),
            VERSION_ROW_LINEAGE.keyframe_number.label(KEYFRAME_NUMBER),
        )
        .join(NETWORK, NETWORK.c.network_id == VERSION.c.network_id)
        .where(VERSION.c.network_id == network_id, VERSION.c.version_number == version_number)
    )
    row = (await connection.execute(statement)).first()
    return None if row is None else VersionAt(row, _bind_lineage(row))


def _bind_lineage(version: Row[Any]) -> Lineage:
    return Lineage(
        literal(version.network_id, BigInteger()),
        literal(version.keyframe_id, BigInteger()),
        literal(version.ancestors, ARRAY(Integer)),
        literal(version._mapping[KEYFRAME_NUMBER], Integer()),
    )


def build_child_lineage(parent: Lineage, child: Row[Any]) -> Lineage:
    """``child`` holds its parent's keyframe."""
    return parent._replace(ancestors=literal(child.ancestors, ARRAY(Integer)))


def build_rows_in_version_query(table: LineageTable, lineage: Lineage) -> Select[Any]:
    """The two halves never share a row: a keyframe row was added on or before the
    keyframe's version, which the segment leaves out."""
    own_tables = (table.rows, table.removals, table.keyframe_rows)
    removed = (
        exists()
        .where(
            table.removals.c.row_id == table.rows.c.row_id,
            _is_in_segment(table.removals.c.removed_in, lineage),
        )
        .correlate_except(table.removals)
    )
    listed = (
        select(table.rows)
        .join(table.keyframe_rows, table.keyframe_rows.c.row_id == table.rows.c.row_id)
        .where(table.keyframe_rows.c.keyframe_id == lineage.keyframe_id, ~removed)
        .correlate_except(*own_tables)
    )
    added = (
        select(table.rows)
        .where(table.rows.c.network_id == lineage.network_id)
        .where(_is_in_segment(table.rows.c.added_in, lineage), ~removed)
        .correlate_except(*own_tables)
    )
    return select(union_all(listed, added).subquery("in_version"))


def _is_in_segment(number: ColumnElement[int], lineage: Lineage) -> ColumnElement[bool]:
    """The keyframe is on the version's ancestor list, and a version's number is always
    above its parent's, so the ancestors newer than the keyframe are those numbered above it."""
    return and_(number == any_(lineage.ancestors), number > lineage.keyframe_number)


VALUE_KEY_COLUMNS = (
    "row_id",
    "component_type",
    "component_name",
    "attribute",
    "is_unmapped",
    "is_output",
    "value_kind",
)


def build_value_keys_in_version_query(lineage: Lineage) -> Select[Any]:
    """Names each value row in the version and answers none of its numbers."""
    in_version = build_rows_in_version_query(VALUES, lineage).subquery("values_in_version")
    return select(*(in_version.c[name] for name in VALUE_KEY_COLUMNS))


def build_values_in_version_without_series_query(lineage: Lineage) -> Select[Any]:
    """Every value row in the version, a series with its ``length`` in place of its numbers and a
    curve's numbers as ``curve_values``."""
    in_version = build_rows_in_version_query(VALUES, lineage).subquery("values_in_version")
    return _build_values_without_series_query(in_version)


def build_component_values_without_series_query(
    lineage: Lineage, components: Sequence[ComponentKey]
) -> Select[Any]:
    """As ``build_values_in_version_without_series_query``, for the rows of ``components``
    alone."""
    in_version = build_rows_in_version_query(VALUES, lineage).subquery("values_in_version")
    requested = _build_component_table(components)
    return _build_values_without_series_query(in_version).join(
        requested,
        and_(
            requested.c.component_type == in_version.c.component_type,
            requested.c.component_name == in_version.c.component_name,
        ),
    )


class ValueSelection(NamedTuple):
    """The value rows of the components of ``component_types``, of ``components`` among them,
    or of every component when either is None. ``columns`` keeps, of each type as stored,
    the rows of the attributes its ``TypeColumns`` selects."""

    component_types: Set[str] | None = None
    components: Sequence[ComponentKey] | None = None
    columns: Mapping[str, TypeColumns] | None = None


SCALAR_COLUMNS = (
    "attribute",
    "is_unmapped",
    "number_value",
    "integer_value",
    "text_value",
    "boolean_value",
)


def build_scalars_by_component_query(lineage: Lineage, selection: ValueSelection) -> Select[Any]:
    """One row per component, each of ``SCALAR_COLUMNS`` an array holding one entry per
    scalar value of the component."""
    values = _build_selected_values(lineage, selection)
    # Ordered by one unique key, because PostgreSQL does not promise that two unordered
    # aggregates of one group see its rows in the same order.
    return (
        select(
            values.c.component_type,
            values.c.component_name,
            *(
                # NullType keeps asyncpg's lists: ARRAY's result processor copies each one.
                func.array_agg(
                    aggregate_order_by(values.c[name], values.c.row_id), type_=NullType()
                ).label(name)
                for name in SCALAR_COLUMNS
            ),
        )
        .where(values.c.value_kind == SCALAR)
        .group_by(values.c.component_type, values.c.component_name)
    )


def build_parameter_values_query(lineage: Lineage, selection: ValueSelection) -> Select[Any]:
    """As ``build_values_in_version_without_series_query``, for the selection's rows that are
    not a scalar."""
    values = _build_selected_values(lineage, selection)
    return _build_values_without_series_query(values).where(values.c.value_kind != SCALAR)


def _build_selected_values(lineage: Lineage, selection: ValueSelection) -> Subquery:
    in_version = build_rows_in_version_query(VALUES, lineage).subquery("values_in_version")
    selected = select(in_version)
    if selection.component_types is not None:
        selected = selected.where(
            in_version.c.component_type == any_(_build_text_array(selection.component_types))
        )
    if selection.columns:
        selected = selected.where(_build_columns_condition(in_version, selection.columns))
    if selection.components is not None:
        requested = _build_component_table(selection.components)
        selected = selected.join(
            requested,
            and_(
                requested.c.component_type == in_version.c.component_type,
                requested.c.component_name == in_version.c.component_name,
            ),
        )
    return selected.subquery("selected_values")


_PYTHON_END = r"(?![\s\S])"


def _build_postgresql_pattern(pattern: str) -> str:
    """A ``PortFamily.pattern`` as PostgreSQL reads it.

    Both anchors are added here. The pattern ends with ``(?![\\s\\S])`` so that Python's
    ``$`` cannot match before a final newline, and PostgreSQL has no lookahead, so the end
    takes its own ``$``; no stored attribute name holds a newline. The start takes its own
    ``^`` because the selection matches with ``re.match``, which anchors the start itself,
    so a declared pattern need not carry a ``^`` and PostgreSQL's ``~`` would otherwise
    match the pattern anywhere in the name.
    """
    return f"^(?:{pattern.removesuffix(_PYTHON_END)})$"


def _build_columns_condition(
    in_version: Subquery, columns: Mapping[str, TypeColumns]
) -> ColumnElement[bool]:
    attribute = in_version.c.attribute
    return or_(
        *(
            and_(
                in_version.c.component_type == component_type,
                or_(
                    attribute == any_(_build_text_array(selected.attributes)),
                    *(
                        attribute.regexp_match(_build_postgresql_pattern(pattern))
                        for pattern in selected.port_patterns
                    ),
                ),
            )
            for component_type, selected in columns.items()
        )
    )


def _build_component_table(components: Sequence[ComponentKey]) -> TableValuedAlias:
    """Two aligned array parameters, not a pair of parameters per component: asyncpg takes
    at most 32,767, and a whole type can hold more."""
    return (
        func.unnest(
            literal([component.component_type for component in components], ARRAY(Text)),
            literal([component.name for component in components], ARRAY(Text)),
        )
        .table_valued("component_type", "component_name")
        .render_derived(name="requested_components")
    )


def _build_values_without_series_query(in_version: Subquery) -> Select[Any]:
    is_series = in_version.c.value_kind == SERIES
    return select(
        *(column for column in in_version.c if column.name != "values"),
        case((is_series, None), else_=in_version.c["values"]).label("curve_values"),
    )


def build_components_of_types_query(lineage: Lineage, component_types: Set[str]) -> Select[Any]:
    """The type and name of each component in the version whose type, as stored, is one of
    ``component_types``."""
    in_version = build_rows_in_version_query(COMPONENTS, lineage).subquery("components_in_version")
    return select(in_version.c.component_type, in_version.c.name).where(
        in_version.c.component_type == any_(_build_text_array(component_types))
    )


def _build_text_array(texts: Set[str]) -> ColumnElement[list[str]]:
    """One array parameter: asyncpg takes at most 32,767, and a whole type can hold more."""
    return literal(sorted(texts), ARRAY(Text))


def build_component_count_query(lineage: Lineage) -> Select[Any]:
    in_version = build_rows_in_version_query(COMPONENTS, lineage).subquery("components_in_version")
    return (
        select(in_version.c.component_type, func.count().label(COMPONENT_COUNT))
        .where(in_version.c.component_type != "")
        .group_by(in_version.c.component_type)
    )


_FUNCTION_BY_AGGREGATE: dict[SeriesAggregate, Callable[[ColumnElement[Any]], Function[Any]]] = {
    SeriesAggregate.MEAN: func.avg,
    SeriesAggregate.MIN: func.min,
    SeriesAggregate.MAX: func.max,
}
"""PostgreSQL holds a NaN to be larger than every other value, as DuckDB does, so the
minimum of a series holding one is its smallest number, and the maximum is the NaN."""


def _build_aggregate(aggregate: SeriesAggregate, number: ColumnElement[Any]) -> ColumnElement[Any]:
    return _FUNCTION_BY_AGGREGATE[aggregate](number)


AGGREGATE_LABELS = {
    SeriesAggregate.MEAN: "mean_value",
    SeriesAggregate.MIN: "lowest_value",
    SeriesAggregate.MAX: "highest_value",
}
"""Never ``values``, which the ``answered_numbers`` fixture watches for."""


def build_series_aggregates_query(
    row_ids: Sequence[int], aggregates: Sequence[SeriesAggregate]
) -> Select[Any]:
    """Each aggregate of ``aggregates`` over the stored array of each value row, worked out
    in the database, so none of a stored number crosses into Python. A repeated member of
    ``aggregates`` answers one column, because two columns would share a label."""
    # A NULL element means NaN here, as the read of the same row's values has it: a
    # parquet from another writer can store one. Left as NULL, every aggregate would skip
    # it and answer a finite number for a series the values read answers as NaN.
    without_nulls = func.array_replace(VALUE.c["values"], null(), literal(math.nan, Float(53)))
    numbers = func.unnest(without_nulls).table_valued("number").render_derived(name="series_number")
    worked_out = (
        select(
            *(
                _build_aggregate(aggregate, numbers.c.number).label(AGGREGATE_LABELS[aggregate])
                for aggregate in dict.fromkeys(aggregates)
            ),
        )
        .select_from(numbers)
        .lateral("series_aggregate")
    )
    return select(
        VALUE.c.component_type, VALUE.c.component_name, VALUE.c.attribute, *worked_out.c
    ).select_from(
        VALUE.join(worked_out, true()).join(
            _build_row_id_table(row_ids), VALUE.c.row_id == literal_column("wanted_rows.row_id")
        )
    )


def _build_row_id_table(row_ids: Sequence[int]) -> TableValuedAlias:
    """One array parameter, as ``_build_component_table`` takes one."""
    return (
        func.unnest(literal(list(row_ids), ARRAY(BigInteger)))
        .table_valued("row_id")
        .render_derived(name="wanted_rows")
    )
