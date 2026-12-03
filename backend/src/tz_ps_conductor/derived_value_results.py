"""Derived values worked out from one solved version: its document for the static values
and the filters, and DuckDB reads of only the series and measures an expression names."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from copy import copy
from dataclasses import replace
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_datawarehouse import RunValuesNotKeptError
from tz_ps_datawarehouse.solved_network import HandoverRunValues
from tz_ps_expressions import (
    Number,
    ParsedConstraint,
    Sense,
    build_constraint_shape,
    build_derived_shape,
    calculate_derived_value,
    is_one_name,
    iterate_references,
    parse_derived_value,
)
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    ConstraintCheckError,
    ConstraintProblem,
    ConstraintSyntaxError,
    DerivedValue,
    DerivedValueResult,
    DivisionByZeroError,
    ExpressionMode,
    FloatArray,
    Framework,
    Measure,
    NetworkModel,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
    ValueKind,
    parse_network_without_series,
)
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    Filter,
    FilterOperator,
    Quantity,
    Selection,
    ValueLookup,
)
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_conductor.errors import RunValuesNotHeldError
from tz_ps_conductor.series_patch import SeriesChangeStaging, open_limited_connection

if TYPE_CHECKING:
    import numpy.typing as npt

SeriesReader = Callable[[SeriesSelection], Mapping[SeriesIdentity, "npt.NDArray[np.float64]"]]
RunValuesReader = Callable[[RunValuesQuery], RunValueTable]

_NO_MEASURES = "This server keeps no measures, so this can't be calculated."


class VersionValues:
    """What a calculation reads of one solved version."""

    def __init__(
        self,
        lookup: ValueLookup,
        timestep_count: int,
        read_series: SeriesReader,
        read_run_values: RunValuesReader,
        *,
        framework: Framework,
        is_solved: bool = True,
        metadata: Mapping[str, object] | None = None,
        snapshot_weightings: Mapping[str, Sequence[float]] | None = None,
        energy_weighting_name: str | None = None,
    ) -> None:
        self.framework = framework
        self.is_solved = is_solved
        """Whether the version holds a successful solve's results."""
        self._metadata = metadata or {}
        self._lookup = lookup
        self._timestep_count = timestep_count
        self._snapshot_weightings = snapshot_weightings or {}
        """Every weighting the framework declares, as ``build_snapshot_weightings`` gives
        them."""
        self.energy_weighting_name = energy_weighting_name
        self._read_series = read_series
        self._read_run_values = read_run_values
        self._hides_results = False
        self._read_kept_names: Callable[[str], frozenset[str] | None] | None = None

    @property
    def lookup(self) -> ValueLookup:
        return self._lookup

    @property
    def timestep_count(self) -> int:
        return self._timestep_count

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        facts = self._lookup.find_attribute(component_type, attribute)
        if self._hides_results and facts is not None and facts.kind is AttributeKind.RESULT:
            return None
        return facts

    def build_without_results(self) -> VersionValues:
        """These values with every result hidden, so a variable such as a capacity reads its
        input rather than the solved value a version no solve wrote does not hold."""
        hidden = copy(self)
        hidden._hides_results = True
        return hidden

    def build_narrowed(
        self, read_kept_names: Callable[[str], frozenset[str] | None]
    ) -> VersionValues:
        """These values with every selection narrowed, and a measure that names no
        component narrowed type by type.

        ``read_kept_names`` answers the components of one type to keep, or None to keep the
        type whole, and is asked only for a type a selection names or that holds a value of
        the measure. A selection is narrowed where it is resolved, so one that a built-in
        formula expands into is narrowed too. One that names a single component is left as
        it is, and so is a measure read that names its components: its selection already
        says which.
        """
        narrowed = copy(self)
        narrowed._read_kept_names = read_kept_names
        read = self._read_run_values

        def read_narrowed(query: RunValuesQuery) -> RunValueTable:
            if COMPONENT_KEY in query.filters:
                return read(query)
            by_type = replace(query, group_by=(COMPONENT_TYPE_KEY,), is_over_time=False)
            held = [str(group.group[0]) for group in read(by_type).groups]
            tables = [
                read(
                    replace(query, filters=_build_type_filters(query, kind, read_kept_names(kind)))
                )
                for kind in dict.fromkeys(held)
            ]
            if not tables:
                return read(query)
            groups = tuple(group for table in tables for group in table.groups)
            return replace(tables[0], groups=groups)

        narrowed._read_run_values = read_narrowed
        return narrowed

    def has_network(self) -> bool:
        return self._lookup.has_network()

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        names = self._lookup.list_matches(quantity)
        if self._read_kept_names is None or is_one_name(quantity.filters):
            return names
        kept = self._read_kept_names(quantity.component_type)
        return names if kept is None else [name for name in names if name in kept]

    @property
    def objective(self) -> float | None:
        """The stored objective plus the constant a run that sets
        ``include_objective_constant`` holds apart, so the whole objective either way."""
        objective = _as_number(self._metadata.get(OBJECTIVE))
        if objective is None:
            return None
        return objective + (_as_number(self._metadata.get(OBJECTIVE_CONSTANT)) or 0.0)

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name is None or name not in self._snapshot_weightings:
            return np.ones(self._timestep_count)
        return np.asarray(self._snapshot_weightings[name], dtype=np.float64)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = self._timestep_count if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        held = {name for name in names if name is not None}
        series = (
            self._read_series(
                SeriesSelection(
                    component_types=frozenset({component_type}),
                    attributes=frozenset({attribute}),
                    component_names=frozenset(held),
                    includes_results=True,
                )
            )
            if is_over_time and held
            else {}
        )
        by_name = {
            (identity.component_type.lower(), identity.component_name, identity.attribute): array
            for identity, array in series.items()
        }
        for row, name in enumerate(names):
            if name is None:
                continue
            found: npt.NDArray[np.float64] | float | None = by_name.get(
                (component_type.lower(), name, attribute)
            )
            if found is None:
                found = _as_number(self._lookup.read_value(component_type, name, attribute))
            if found is not None:
                values[row] = found
                is_held[row] = ~np.isnan(values[row])
        return values, is_held

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        held = (self._lookup.read_value(component_type, name, attribute) for name in names)
        return [None if target is None else str(target) for target in held]

    def read_run_values(self, query: RunValuesQuery) -> RunValueTable:
        return self._read_run_values(query)

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        filters: dict[str, frozenset[str]] = {}
        names: list[str] | None = None
        if selection is not None:
            names = self.list_matches(selection)
            filters = {
                COMPONENT_TYPE_KEY: frozenset({selection.component_type}),
                COMPONENT_KEY: frozenset(names),
            }
        table = self._read_run_values(
            RunValuesQuery(
                names=frozenset({measure.name}),
                filters=filters,
                group_by=(COMPONENT_TYPE_KEY, COMPONENT_KEY),
                is_over_time=measure.is_over_time,
            )
        )
        by_key = {(str(group.group[0]), str(group.group[1])): group for group in table.groups}
        if names is None:
            types = [kind for kind, _ in by_key]
            names = [name for _, name in by_key]
        else:
            assert selection is not None
            types = [selection.component_type] * len(names)
        width = self._timestep_count if measure.is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, key in enumerate(zip(types, names, strict=True)):
            group = by_key.get(key)
            if group is None:
                continue
            values[row] = group.total if group.values is None else group.values
            is_held[row] = ~np.isnan(values[row])
        return Cells(values, is_held, tuple(names), tuple(types), measure.is_over_time)


def _build_type_filters(
    query: RunValuesQuery, component_type: str, kept: frozenset[str] | None
) -> dict[str, frozenset[str]]:
    filters = {**query.filters, COMPONENT_TYPE_KEY: frozenset({component_type})}
    return filters if kept is None else {**filters, COMPONENT_KEY: kept}


def build_version_values(
    document: Mapping[str, Any],
    read_series: SeriesReader,
    read_run_values: RunValuesReader,
    *,
    is_solved: bool = True,
) -> VersionValues | None:
    """``document`` is in the form that ``NetworkModel.serialize_with_series_lengths``
    writes. The lookup reads it without its series, so a network in memory and the same
    network saved give the same cells."""
    model = parse_network_without_series(document)
    framework = get_framework_or_fallback(model.framework_name)
    lookup = framework.find_value_lookup(model)
    if lookup is None:
        return None
    return VersionValues(
        lookup,
        len(model.timesteps),
        read_series,
        read_run_values,
        framework=framework,
        is_solved=is_solved,
        metadata=model.metadata,
        snapshot_weightings=model.build_snapshot_weightings(),
        energy_weighting_name=framework.energy_weighting_name,
    )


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


def build_derived_value_results(
    derived_values: Sequence[DerivedValue],
    framework_name: str,
    values: VersionValues | None,
) -> tuple[DerivedValueResult, ...]:
    """Each derived value's cells, or the problem that leaves it with none; one problem
    never costs another derived value its cells. ``values`` None is a framework whose
    derived values cannot be calculated yet."""
    return tuple(
        _build_result(index, held, framework_name, values)
        for index, held in enumerate(derived_values)
    )


def _build_result(
    index: int, held: DerivedValue, framework_name: str, values: VersionValues | None
) -> DerivedValueResult:
    if values is None:
        message = f"Derived values can't be calculated on {framework_name} yet."
        return DerivedValueResult(held, None, ConstraintProblem(index, held.name, message))
    try:
        expression = parse_derived_value(held.expression)
        return DerivedValueResult(
            held, calculate_derived_value(expression, values, values.framework)
        )
    except (ConstraintSyntaxError, ConstraintCheckError, DivisionByZeroError) as refusal:
        problem = ConstraintProblem(
            index, held.name, refusal.message, refusal.position, refusal.end
        )
    except RunValuesNotKeptError:
        problem = ConstraintProblem(index, held.name, _NO_MEASURES)
    return DerivedValueResult(held, None, problem)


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


def _as_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def build_reference_preview(
    reference: str,
    mode: ExpressionMode,
    values: VersionValues | None,
    framework_name: str,
    limit: int,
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
    cells = None
    if isinstance(first, Quantity) and _has_value(first, mode, values):
        cells = _build_first_cells(first, names[:limit], values, limit)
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
    quantity: Quantity, names: list[str], values: VersionValues, limit: int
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
    cells = calculate_derived_value(quantity, values, values.framework)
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
