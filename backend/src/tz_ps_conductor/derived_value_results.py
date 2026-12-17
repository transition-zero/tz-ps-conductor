from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import numpy as np
from tz_ps_datawarehouse import (
    AggregateOutOfMemoryError,
    NetworkWarehouse,
    ReadCells,
    RunValuesNotKeptError,
    calculate_grid_shape,
    read_expression_cells,
)
from tz_ps_datawarehouse.solved_network import HandoverRunValues
from tz_ps_expression_sql import UnsupportedPart, build_aggregate_plan
from tz_ps_expressions import (
    Expression,
    Number,
    ParsedConstraint,
    RunValuesReader,
    Sense,
    UnlabelledReadError,
    VersionValues,
    build_constraint_shape,
    build_derived_shape,
    build_parsed_version_values,
    build_version_values,
    is_one_name,
    iterate_references,
    parse_derived_value,
)
from tz_ps_models import (
    ConstraintCheckError,
    ConstraintProblem,
    ConstraintSyntaxError,
    DerivedValue,
    DerivedValueResult,
    DivisionByZeroError,
    ExpressionMode,
    FloatArray,
    NetworkDocument,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
    ValueKind,
)
from tz_ps_models.attribute_names import find_member_name
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.expressions import (
    AttributeKind,
    Cells,
    Filter,
    FilterOperator,
    Quantity,
)

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import QueryTooLargeError, RunValuesNotHeldError
from tz_ps_conductor.read_limits import ReadLimits, calculate_read_numbers
from tz_ps_conductor.series_patch import (
    SeriesChangeStaging,
    SeriesStagingSpace,
    open_limited_connection,
)

if TYPE_CHECKING:
    import numpy.typing as npt

_NO_MEASURES = "This server keeps no measures, so this can't be calculated."

_NO_MEMORY = "This needs more memory than one read may take. Narrow it with a selection."

_PREVIEW_TOO_LARGE = "This network holds too many timesteps to preview within the read budget."


def build_network_values(
    model: NetworkModel, run_values: HandoverRunValues | None
) -> VersionValues | None:
    """What a calculation reads of a network in memory. Without ``run_values`` a measure
    raises RunValuesNotHeldError."""
    document = model.serialize_with_series_lengths()
    return build_version_values(
        document,
        lambda selection: _build_held_series(model, selection),
        _build_run_values_reader(model, document, run_values),
    )


def _build_run_values_reader(
    model: NetworkModel, document: Mapping[str, Any], run_values: HandoverRunValues | None
) -> RunValuesReader:
    if run_values is None:
        return lambda query: _read_held_run_values(model, query)
    return lambda query: run_values.read_table(document, query)


def _build_held_series(
    model: NetworkModel, selection: SeriesSelection
) -> dict[SeriesIdentity, FloatArray]:
    return {
        identity: parameter.values
        for component in model.components
        for parameter in component.parameters
        if parameter.value_kind is ValueKind.SERIES
        and selection.is_selected(
            identity := SeriesIdentity(
                component.component_type, component.name, parameter.attribute
            )
        )
    }


def _read_held_run_values(model: NetworkModel, query: RunValuesQuery) -> RunValueTable:
    measures = ", ".join(repr(name) for name in sorted(query.names))
    raise RunValuesNotHeldError(
        f"the network {model.name!r} holds no run values in memory, so the measure {measures} "
        "cannot be read from it"
    )


def validate_formulas_name_their_labels(
    formulas: Iterable[str], values: VersionValues | None
) -> None:
    """Raises LabelRequiredError where a formula reads a result or a measure of a network
    that holds a dimension and names no label of it. Such a network holds each of them
    once for each label and none under no label, so the formula would answer 0 as if it
    had read one. Every other problem of a formula is left for its plan to report."""
    if values is None:
        return
    for formula in formulas:
        try:
            values.build_at_labels_of(parse_derived_value(formula))
        except UnlabelledReadError as unlabelled:
            raise LabelRequiredError(None, unlabelled.dimension) from None
        except (ConstraintSyntaxError, ConstraintCheckError):
            continue


def build_derived_value_results(
    derived_values: Sequence[DerivedValue],
    framework_name: str,
    values: VersionValues | None,
    read_aggregate: ReadCells,
    limits: ReadLimits,
) -> tuple[DerivedValueResult, ...]:
    """Each derived value's cells, or the problem that leaves it with none; one problem
    never costs another derived value its cells. ``values`` None is a framework whose
    derived values cannot be calculated yet."""
    return tuple(
        _build_result(index, held, framework_name, values, read_aggregate, limits)
        for index, held in enumerate(derived_values)
    )


def _build_result(
    index: int,
    held: DerivedValue,
    framework_name: str,
    values: VersionValues | None,
    read_aggregate: ReadCells,
    limits: ReadLimits,
) -> DerivedValueResult:
    if values is None:
        message = f"Derived values can't be calculated on {framework_name} yet."
        return DerivedValueResult(held, None, ConstraintProblem(index, held.name, message))
    try:
        expression = parse_derived_value(held.expression)
        return DerivedValueResult(
            held, read_derived_value_cells(expression, values, read_aggregate, limits)
        )
    except (ConstraintSyntaxError, ConstraintCheckError, DivisionByZeroError) as refusal:
        problem = ConstraintProblem(
            index, held.name, refusal.message, refusal.position, refusal.end
        )
    except RunValuesNotKeptError:
        problem = ConstraintProblem(index, held.name, _NO_MEASURES)
    except QueryTooLargeError as refusal:
        # One derived value too large to read leaves every other one its cells.
        problem = ConstraintProblem(index, held.name, str(refusal))
    except AggregateOutOfMemoryError:
        problem = ConstraintProblem(index, held.name, _NO_MEMORY)
    return DerivedValueResult(held, None, problem)


def read_derived_value_cells(
    expression: Expression, values: VersionValues, read_aggregate: ReadCells, limits: ReadLimits
) -> Cells:
    """``expression`` worked out where the version keeps its values, as one value for each
    component and each timestep.

    Raises ConstraintCheckError for a formula the check refuses and for one no plan
    compiles, so a caller reads both as it reads the language's own refusal.
    """
    # The compiler asserts what this check refuses, such as an attribute the type does not
    # declare, so the check must run first.
    build_derived_shape(expression, values, values.framework)
    plan = build_aggregate_plan(expression, values)
    if isinstance(plan, UnsupportedPart):
        raise ConstraintCheckError(plan.reason, plan.position, plan.end)
    if plan.reduction is None:
        limits.validate_read_size(calculate_read_numbers(*calculate_grid_shape(plan)))
    return read_expression_cells(plan, read_aggregate)


def build_stored_version_values(
    networks: NetworkWarehouse,
    staging_space: SeriesStagingSpace,
    stored: NetworkDocument,
    model: NetworkModel,
) -> VersionValues | None:
    """The ``ValueSource`` over a version the warehouse holds: its document, the series
    each expression names read through a staged parquet, and its run values. ``model`` is
    ``stored.document`` parsed without its series.

    None where the framework cannot work a derived value out yet, as
    ``build_version_values`` answers it.
    """
    record = stored.record
    version = record.version.version_id
    return build_parsed_version_values(
        model,
        lambda selection: read_version_series(networks, staging_space, record, selection),
        lambda query: networks.read_run_values(record.key, query, version_id=version),
        is_solved=record.version.status is NetworkStatus.SUCCEEDED,
        stepped_inputs=frozenset(
            (held.identity.component_type.lower(), held.identity.attribute)
            for held in stored.series
        ),
        member_series=frozenset(
            (
                held.identity.component_type.lower(),
                held.identity.component_name,
                held.identity.attribute,
            )
            for held in stored.series
            if find_member_name(held.identity.attribute) is not None
        ),
    )


def read_version_series(
    networks: NetworkWarehouse,
    staging_space: SeriesStagingSpace,
    record: NetworkRecord,
    selection: SeriesSelection,
) -> dict[SeriesIdentity, FloatArray]:
    """The series the selection names, read through a staged parquet so no number becomes
    a Python float on the way."""
    staging = staging_space.build_staging(
        str(uuid4()), ComponentTypeSpellings.build_for_framework(record.framework_name)
    )
    try:
        networks.write_input_series(
            record.key,
            staging.staged_parquet,
            version_id=record.version.version_id,
            selection=selection,
        )
        return read_staged_series(staging, len(record.timesteps))
    finally:
        staging.discard()


def read_staged_series(
    staging: SeriesChangeStaging, timestep_count: int
) -> dict[SeriesIdentity, npt.NDArray[np.float64]]:
    """Each series the staged parquet holds, as one array of the time axis's length, with
    no number becoming a Python float. A timestep a series holds no value at is NaN."""
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    ordering = "component_type, component_name, attribute"
    with open_limited_connection(staging.limits) as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=staging.staged_parquet))
        identities = connection.execute(
            f"SELECT {ordering} FROM read_parquet('{SERIES_URL}') GROUP BY ALL ORDER BY ALL"
        ).fetchall()
        found = connection.execute(
            f"SELECT dense_rank() OVER (ORDER BY {ordering}) - 1 AS series, timestep_index, value "
            f"FROM read_parquet('{SERIES_URL}')"
        ).fetchnumpy()
    arrays = np.full((len(identities), timestep_count), np.nan)
    indexes = np.asarray(found["timestep_index"], dtype=np.int64)
    kept = indexes < timestep_count
    # DuckDB answers a NULL in a masked array, and `asarray` drops the mask and leaves the
    # 0.0 under it, which reads as a value the version does not hold.
    values = np.ma.filled(found["value"], np.nan).astype(np.float64, copy=False)
    arrays[np.asarray(found["series"], dtype=np.int64)[kept], indexes[kept]] = values[kept]
    return {
        SeriesIdentity(str(component_type), str(name), str(attribute)): arrays[row]
        for row, (component_type, name, attribute) in enumerate(identities)
    }


def build_reference_preview(
    reference: str,
    mode: ExpressionMode,
    values: VersionValues | None,
    framework_name: str,
    limit: int,
    read_aggregate: ReadCells,
    limits: ReadLimits,
) -> tuple[int, tuple[tuple[str, str], ...], Cells | None, ConstraintProblem | None]:
    """The matches, the first ``limit`` of them, the cells of the first ``limit``
    components and timesteps where the mode reads a value, and the problem in its place.
    A variable or a result has no value in a constraint, nor before a solve."""
    if values is None:
        message = f"Expressions can't be previewed on {framework_name} yet."
        return 0, (), None, ConstraintProblem(0, "", message)
    try:
        expression = parse_derived_value(reference)
        if mode is ExpressionMode.DERIVED:
            build_derived_shape(expression, values, values.framework)
        else:
            build_constraint_shape(
                ParsedConstraint(expression, Sense.LESS_EQUAL, Number(0.0, 0, end=0), 0),
                values,
                values.framework,
            )
    except (ConstraintSyntaxError, ConstraintCheckError) as refusal:
        problem = ConstraintProblem(0, "", refusal.message, refusal.position, refusal.end)
        return 0, (), None, problem
    first = next(iterate_references(expression), None)
    if first is None:
        return 0, (), None, None
    names = values.list_matches(first)
    shown = tuple((first.component_type, name) for name in names[:limit])
    if not isinstance(first, Quantity) or not _has_value(first, mode, values):
        return len(names), shown, None, None
    try:
        cells = _build_first_cells(first, names[:limit], values, limit, read_aggregate, limits)
    except QueryTooLargeError:
        return len(names), shown, None, ConstraintProblem(0, "", _PREVIEW_TOO_LARGE)
    except AggregateOutOfMemoryError:
        return len(names), shown, None, ConstraintProblem(0, "", _NO_MEMORY)
    return len(names), shown, cells, None


def _has_value(quantity: Quantity, mode: ExpressionMode, values: VersionValues) -> bool:
    owner = quantity.component_type
    if quantity.step is not None:
        facts = values.find_attribute(owner, quantity.step)
        owner = owner if facts is None or facts.references is None else facts.references
    facts = values.find_attribute(owner, quantity.attribute)
    if facts is None:
        return False
    return facts.kind is AttributeKind.INPUT or (
        mode is ExpressionMode.DERIVED and values.is_solved
    )


def _build_first_cells(
    quantity: Quantity,
    names: list[str],
    values: VersionValues,
    limit: int,
    read_aggregate: ReadCells,
    limits: ReadLimits,
) -> Cells:
    """Only the first components are read, by naming them in the selection."""
    if not is_one_name(quantity.filters):
        quantity = replace(
            quantity,
            filters=(
                Filter(
                    "name",
                    tuple(names),
                    quantity.position,
                    FilterOperator.IN,
                    end=quantity.end,
                ),
            ),
        )
    cells = read_derived_value_cells(quantity, values, read_aggregate, limits)
    weighting = cells.weighting
    return replace(
        cells,
        values=cells.values[:, :limit],
        is_held=cells.is_held[:, :limit],
        once=None if cells.once is None else cells.once[:, :limit],
        weighting=None
        if weighting is None
        else replace(weighting, values=weighting.values[:limit]),
    )
