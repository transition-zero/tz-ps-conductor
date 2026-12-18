"""The ``ValueSource`` over one version: its document for the static values and the
filters, and two injected readers for the series and the measures an expression names."""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence
from copy import copy
from dataclasses import replace
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_models.attribute_names import build_member_name, find_member_name
from tz_ps_models.errors import ConstraintCheckError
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
from tz_ps_models.framework import Framework, get_framework_or_fallback
from tz_ps_models.measures import Measure
from tz_ps_models.network import NetworkModel, parse_network_without_series
from tz_ps_models.parameter import ValueKind
from tz_ps_models.run_result import OBJECTIVE, OBJECTIVE_CONSTANT
from tz_ps_models.run_values import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    RunValueGroup,
    RunValuesQuery,
    RunValueTable,
)
from tz_ps_models.series_table import SeriesIdentity, SeriesSelection

from tz_ps_expressions._checks import is_measure, is_one_name, iterate_built_in_expansions
from tz_ps_expressions._tree import Expression, iterate_calls, iterate_references
from tz_ps_expressions.value_source import find_solved_attribute

if TYPE_CHECKING:
    import numpy.typing as npt

SeriesValuesReader = Callable[[SeriesSelection], Mapping[SeriesIdentity, "npt.NDArray[np.float64]"]]
RunValuesReader = Callable[[RunValuesQuery], RunValueTable]


class VersionValues:
    def __init__(
        self,
        lookup: ValueLookup,
        timestep_count: int,
        read_series: SeriesValuesReader,
        read_run_values: RunValuesReader,
        *,
        framework: Framework,
        is_solved: bool = True,
        metadata: Mapping[str, object] | None = None,
        snapshot_weightings: Mapping[str, Sequence[float]] | None = None,
        energy_weighting_name: str | None = None,
        stepped_inputs: frozenset[tuple[str, str]] | None = None,
        labels: Mapping[str, frozenset[str]] | None = None,
        member_series: frozenset[tuple[str, str, str]] = frozenset(),
    ) -> None:
        self.framework = framework
        self.is_solved = is_solved
        self._metadata = metadata or {}
        self._lookup = lookup
        self._snapshot_weightings = snapshot_weightings or {}
        """Every weighting the framework declares, as ``build_snapshot_weightings`` gives
        them."""
        self.energy_weighting_name = energy_weighting_name
        self._read_series = read_series
        self._read_run_values = read_run_values
        self._hides_results = False
        self._read_kept_names: Callable[[str], frozenset[str] | None] | None = None
        self._window = slice(0, timestep_count)
        self._stepped_inputs = stepped_inputs
        self._reads_stored_series_only = False
        self._labels = labels or {}
        """The keys of the labels of each dimension the version holds."""
        self._member_series = member_series
        """Each input series the version holds for one label, as the component type folded
        to lower case, the component and the member's name."""
        self._coordinates: dict[str, str] = {}

    @property
    def lookup(self) -> ValueLookup:
        return self._lookup

    @property
    def timestep_count(self) -> int:
        return self._window.stop - self._window.start

    @property
    def first_timestep(self) -> int:
        return self._window.start

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        facts = self._lookup.find_attribute(component_type, attribute)
        if self._hides_results and facts is not None and facts.kind is AttributeKind.RESULT:
            return None
        if facts is None or not self._holds_no_stepped_input(component_type, attribute, facts):
            return facts
        return replace(facts, is_over_time=False)

    def build_as_read(self) -> VersionValues:
        """These values as a read of this version answers them, which a value query's plan
        compiles against. An input the version holds no series for then reads as one number
        for each component, whatever the framework says the attribute may hold.

        Every other caller asks what the attribute may hold, because a key is refused on
        that: a version that happens to store no series for an attribute does not turn that
        attribute into a key."""
        read = copy(self)
        read._reads_stored_series_only = True
        return read

    def _holds_no_stepped_input(
        self, component_type: str, attribute: str, facts: AttributeFacts
    ) -> bool:
        """Whether this version holds no series for an input the framework says may vary
        over time, so every component reads its one number.

        Only an input is read this way. A variable and a result are written by a solve,
        which the list of held series does not name. A version with no timestep at all is
        read as it was before, because a value over no time answers no number."""
        if not self._reads_stored_series_only or self._stepped_inputs is None:
            return False
        if not facts.is_over_time or facts.kind is not AttributeKind.INPUT:
            return False
        if not self.timestep_count:
            return False
        member = self._find_member(attribute)
        return all(
            (component_type.lower(), held) not in self._stepped_inputs
            for held in (attribute, member)
            if held is not None
        )

    @property
    def coordinates(self) -> tuple[tuple[str, str], ...]:
        """The label of each dimension every read of these values answers for."""
        return tuple(sorted(self._coordinates.items()))

    def build_at_labels(self, coordinates: Mapping[str, str]) -> VersionValues:
        """These values at ``coordinates``: an input reads the value it takes there, a
        result reads the one the solve wrote for those labels, and a measure reads the rows
        of those labels alone. The caller has validated ``coordinates`` against the
        version's dimensions."""
        if dict(coordinates) == self._coordinates:
            return self
        labelled = copy(self)
        labelled._coordinates = dict(coordinates)
        return labelled

    def build_at_labels_of(self, expression: Expression) -> VersionValues:
        """These values at the labels ``expression`` names in a filter, as
        ``Type[dimension="key"]`` writes one, and at this source's own labels for each
        dimension it names none of. One formula reads one label of each dimension.

        Raises ConstraintCheckError where the formula names two labels of one dimension, or
        a label other than this source's own, and where it reads a result or a measure and
        a dimension of the version is left with no label: the version holds each result
        once for each label and never on its own.
        """
        if not self._labels:
            return self
        coordinates = read_formula_labels(expression, self._labels, self._coordinates)
        labelled = self.build_at_labels(coordinates)
        labelled._validate_results_are_labelled(expression)
        labelled._validate_filters_compare_no_member(expression)
        return labelled

    def _validate_filters_compare_no_member(self, expression: Expression) -> None:
        """A filter compares the plain value, so at a label where a component holds a member
        of an input it would select by a value the read does not use, and a result holds no
        plain value at all on a network with a dimension."""
        for reference in iterate_references(expression):
            every = Selection(reference.component_type, (), reference.position, end=reference.end)
            for wanted in reference.filters:
                if wanted.step is not None or wanted.key in self._labels:
                    continue
                if self._is_output(reference.component_type, wanted.key):
                    raise ConstraintCheckError(
                        f"The network holds `{wanted.key}` once for each label, and a filter "
                        f"cannot compare the result `{wanted.key}` in a read at a label yet. "
                        "Remove the filter, or select the components by name.",
                        wanted.position,
                        wanted.end,
                    )
                found = self.find_member_read(
                    reference.component_type, wanted.key, self._lookup.list_matches(every)
                )
                if found is not None and found[1]:
                    raise ConstraintCheckError(
                        f"`{wanted.key}` takes a value of its own at the label this read "
                        f"names, and a filter cannot compare `{wanted.key}` in a read at a "
                        "label yet. Remove the filter, or select the components by name.",
                        wanted.position,
                        wanted.end,
                    )

    def _validate_results_are_labelled(self, expression: Expression) -> None:
        unnamed = next((name for name in self._labels if name not in self._coordinates), None)
        if unnamed is None:
            return
        expansions = iterate_built_in_expansions(expression, self.framework)
        for part in (expression, *(expansion for _, expansion in expansions)):
            for call in iterate_calls(part):
                if is_measure(self.framework, call.function):
                    raise UnlabelledReadError(unnamed, call.position, call.end)
            for reference in iterate_references(part):
                if not isinstance(reference, Quantity):
                    continue
                if self._is_a_result_read(reference):
                    raise UnlabelledReadError(unnamed, reference.position, reference.end)

    def _is_a_result_read(self, reference: Quantity) -> bool:
        """Whether the solve wrote what ``reference`` reads. A variable reads its solved
        value where these values hold results, and its input where they hide them."""
        owner = reference.component_type
        if reference.step is not None:
            stepped = self.find_attribute(owner, reference.step)
            if stepped is None or stepped.references is None:
                return False
            owner = stepped.references
        return self._is_output(owner, find_solved_attribute(self, owner, reference.attribute))

    def _is_output(self, component_type: str, attribute: str) -> bool:
        if self.find_attribute(component_type, attribute) is None:
            return False
        declared = self.framework.find_component_type(component_type)
        return declared is not None and declared.is_output_attribute(attribute)

    def _find_member(self, attribute: str) -> str | None:
        """The name ``attribute`` holds its value under at these labels, None where these
        values name no label or ``attribute`` already names one."""
        if not self._coordinates or find_member_name(attribute) is not None:
            return None
        return build_member_name(attribute, self._coordinates)

    def find_member_read(
        self, component_type: str, attribute: str, names: Sequence[str | None]
    ) -> tuple[str, frozenset[str]] | None:
        """The member of ``attribute`` at these labels, and those of ``names`` whose series
        is read under it rather than under ``attribute``. None where these values name no
        label.

        A result is held under its member alone. An input is read under its member by a
        component that holds one, as a series or as one number, and under its own name by
        every other: the member comes before the plain value, whichever of them is a series.
        """
        member = self._find_member(attribute)
        facts = self._lookup.find_attribute(component_type, attribute)
        if member is None or facts is None:
            return None
        held = frozenset(name for name in names if name is not None)
        if self._is_output(component_type, attribute):
            return member, held
        kind = component_type.lower()
        return member, frozenset(
            name
            for name in held
            if (kind, name, member) in self._member_series
            or _as_number(self._lookup.read_value(component_type, name, member)) is not None
        )

    def build_without_results(self) -> VersionValues:
        """These values with every result attribute hidden from the attribute lookup, so a
        variable such as a capacity reads its input. The objective and the measures still
        read their own sources."""
        hidden = copy(self)
        hidden._hides_results = True
        return hidden

    def build_windowed(self, start: int, stop: int) -> VersionValues:
        """These values over the snapshots from ``start`` to ``stop`` alone, so a formula
        that reduces over time reduces over them."""
        windowed = copy(self)
        windowed._window = slice(start, stop)
        return windowed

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
        objective = _as_number(self._metadata.get(OBJECTIVE))
        if objective is None:
            return None
        return objective + (_as_number(self._metadata.get(OBJECTIVE_CONSTANT)) or 0.0)

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name is None or name not in self._snapshot_weightings:
            return np.ones(self.timestep_count)
        return np.asarray(self._snapshot_weightings[name], dtype=np.float64)[self._window]

    def read_series(
        self, selection: SeriesSelection
    ) -> Mapping[SeriesIdentity, npt.NDArray[np.float64]]:
        """Each series over the version's whole time axis. A series the version holds none
        of is left out, rather than answered as gaps."""
        return self._read_series(selection)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = self.timestep_count if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        held = {name for name in names if name is not None}
        member = self._find_member(attribute)
        read = (attribute,) if member is None else (member, attribute)
        series = (
            self._read_series(
                SeriesSelection(
                    component_types=frozenset({component_type}),
                    attributes=frozenset(read),
                    component_names=frozenset(held),
                    includes_results=True,
                )
            )
            if is_over_time and held
            else {}
        )
        by_name = {
            (identity.component_type.lower(), identity.component_name, identity.attribute): array[
                self._window
            ]
            for identity, array in series.items()
        }
        for row, name in enumerate(names):
            if name is None:
                continue
            found: npt.NDArray[np.float64] | float | None = None
            for stored in read:
                found = by_name.get((component_type.lower(), name, stored))
                if found is None:
                    found = _as_number(self._lookup.read_value(component_type, name, stored))
                if found is not None:
                    break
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

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        """The read keeps the total row of each component and no row over time, which is
        every component a writer writes: each solver writes a total for every component
        before that component's rows over time. A read that kept the rows over time would
        gather one list of the whole horizon for each component."""
        table = self._read_run_values(
            RunValuesQuery(
                names=frozenset({measure.name}),
                group_by=(COMPONENT_TYPE_KEY, COMPONENT_KEY),
                is_over_time=False,
                coordinates=self._coordinates,
            )
        )
        return [(str(group.group[0]), str(group.group[1])) for group in table.groups]

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        if selection is None:
            return self._build_measure_cells(measure, self._read_measure_groups(measure, {}))
        names = self.list_matches(selection)
        filters = _build_name_filters(selection.component_type, frozenset(names))
        groups = self._read_measure_groups(measure, filters)
        keys = [(selection.component_type, name) for name in names]
        return self._build_measure_cells(measure, groups, keys)

    def read_written_measure(
        self, measure: Measure, components: Sequence[tuple[str, str]]
    ) -> Cells:
        """Of ``components``, each as its type and name, only those the run wrote a row
        for, as a read with no selection names only those."""
        groups: dict[tuple[str, str], RunValueGroup] = {}
        for component_type, names in _build_names_by_type(components).items():
            filters = _build_name_filters(component_type, names)
            groups.update(self._read_measure_groups(measure, filters))
        return self._build_measure_cells(measure, groups)

    def _read_measure_groups(
        self, measure: Measure, filters: dict[str, frozenset[str]]
    ) -> dict[tuple[str, str], RunValueGroup]:
        table = self._read_run_values(
            RunValuesQuery(
                names=frozenset({measure.name}),
                filters=filters,
                group_by=(COMPONENT_TYPE_KEY, COMPONENT_KEY),
                is_over_time=measure.is_over_time,
                coordinates=self._coordinates,
            )
        )
        return {(str(group.group[0]), str(group.group[1])): group for group in table.groups}

    def _build_measure_cells(
        self,
        measure: Measure,
        groups: dict[tuple[str, str], RunValueGroup],
        keys: Sequence[tuple[str, str]] | None = None,
    ) -> Cells:
        rows = list(groups) if keys is None else list(keys)
        width = self.timestep_count if measure.is_over_time else 1
        values = np.zeros((len(rows), width))
        is_held = np.zeros((len(rows), width), dtype=np.bool_)
        for row, key in enumerate(rows):
            group = groups.get(key)
            if group is None:
                continue
            # A timestep no component of the group holds a row for reads None, which
            # numpy stores as NaN. Holding it would count a cell the run never wrote.
            values[row] = group.total if group.values is None else group.values[self._window]
            is_held[row] = ~np.isnan(values[row])
        names = tuple(name for _, name in rows)
        types = tuple(component_type for component_type, _ in rows)
        return Cells(values, is_held, names, types, measure.is_over_time)


class UnlabelledReadError(ConstraintCheckError):
    def __init__(self, dimension: str, position: int, end: int) -> None:
        super().__init__(
            f"This network holds each result and each measure once for each label of "
            f'`{dimension}`. Name one, as in `Type[{dimension}="…"]`.',
            position,
            end,
        )
        self.dimension = dimension


def _build_name_filters(component_type: str, names: frozenset[str]) -> dict[str, frozenset[str]]:
    return {COMPONENT_TYPE_KEY: frozenset({component_type}), COMPONENT_KEY: names}


def _build_names_by_type(components: Sequence[tuple[str, str]]) -> dict[str, frozenset[str]]:
    by_type: dict[str, set[str]] = {}
    for component_type, name in components:
        by_type.setdefault(component_type, set()).add(name)
    return {component_type: frozenset(names) for component_type, names in by_type.items()}


def _build_lookup_model(document: Mapping[str, Any], network: NetworkModel | None) -> NetworkModel:
    """A model that answers what a parse of ``document`` answers. A model in memory can
    hold a component the framework would build as its own typed model, which reads a value
    such as the text ``"false"`` as text where the typed model reads it as False, so that
    model is parsed rather than taken as it stands."""
    if network is None or network.has_a_generic_component_its_framework_declares():
        return parse_network_without_series(document)
    return network.build_without_series()


def _build_type_filters(
    query: RunValuesQuery, component_type: str, kept: frozenset[str] | None
) -> dict[str, frozenset[str]]:
    filters = {**query.filters, COMPONENT_TYPE_KEY: frozenset({component_type})}
    return filters if kept is None else {**filters, COMPONENT_KEY: kept}


def build_version_values(
    document: Mapping[str, Any],
    read_series: SeriesValuesReader,
    read_run_values: RunValuesReader,
    *,
    is_solved: bool = True,
    network: NetworkModel | None = None,
) -> VersionValues | None:
    """``document`` is in the form that ``NetworkModel.serialize_with_series_lengths``
    writes. The lookup reads it without its series, so a network in memory and the same
    network saved give the same cells.

    ``network`` is the model ``document`` was serialized from, where the caller holds it.
    ``NetworkModel.build_without_series`` then gives the lookup its model, and the
    document is not parsed again, unless that model answers True to
    ``has_a_generic_component_its_framework_declares``.
    """
    return build_parsed_version_values(
        _build_lookup_model(document, network),
        read_series,
        read_run_values,
        is_solved=is_solved,
        stepped_inputs=build_stepped_inputs(document),
        member_series=build_member_series(document),
    )


def build_parsed_version_values(
    model: NetworkModel,
    read_series: SeriesValuesReader,
    read_run_values: RunValuesReader,
    *,
    is_solved: bool = True,
    stepped_inputs: frozenset[tuple[str, str]] | None = None,
    member_series: frozenset[tuple[str, str, str]] = frozenset(),
) -> VersionValues | None:
    """``model`` must hold no series, as ``parse_network_without_series`` builds it.
    ``member_series`` names each input series the version holds for one label, as the
    component type folded to lower case, the component and the member's name."""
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
        stepped_inputs=stepped_inputs,
        labels={
            dimension.name: frozenset(label.key for label in dimension.labels)
            for dimension in model.dimensions
        },
        member_series=member_series,
    )


def build_stepped_inputs(document: Mapping[str, Any]) -> frozenset[tuple[str, str]]:
    """Each component type and input attribute the document holds a series for, with the
    type folded to lower case, as a stored row names it.

    An attribute the framework says may vary over time holds one number for every component
    where this answers nothing, and a read of it reads that one number rather than a row for
    every timestep."""
    held = (
        (str(parameter.get(COMPONENT_TYPE_KEY, "")).lower(), str(parameter.get("name", "")))
        for parameter in document.get("parameters", ())
        if parameter.get("value_kind") == ValueKind.SERIES
    )
    return frozenset(pair for pair in held if all(pair))


def build_member_series(document: Mapping[str, Any]) -> frozenset[tuple[str, str, str]]:
    """Each series the document holds under a member's name, as ``VersionValues`` takes
    them."""
    return frozenset(
        (
            str(parameter.get(COMPONENT_TYPE_KEY, "")).lower(),
            str(parameter.get("component_name", "")),
            str(parameter.get("attribute", "")),
        )
        for parameter in document.get("parameters", ())
        if (parameter.get("value_kind") == ValueKind.SERIES or "length" in parameter)
        and find_member_name(str(parameter.get("attribute", ""))) is not None
    )


def read_formula_labels(
    expression: Expression,
    labels: Mapping[str, Collection[str]],
    coordinates: Mapping[str, str],
) -> dict[str, str]:
    """``coordinates``, the labels of a request, with the label ``expression`` names in a
    filter for each dimension of ``labels``, which holds the keys of each dimension.

    Raises ConstraintCheckError where a filter on a dimension is not an equality, names a
    label the dimension does not hold, or names another label than the formula or the
    request names for that dimension."""
    read = dict(coordinates)
    named: set[str] = set()
    for reference in iterate_references(expression):
        for wanted in reference.filters:
            if wanted.step is not None or wanted.key not in labels:
                continue
            _validate_names_one_label(wanted, labels[wanted.key])
            key = wanted.values[0]
            if read.get(wanted.key, key) != key:
                source = "this formula" if wanted.key in named else "the request"
                raise ConstraintCheckError(
                    f"`{wanted.key}` is `{key}` here and `{read[wanted.key]}` in "
                    f"{source}. One formula reads one label of `{wanted.key}`.",
                    wanted.position,
                    wanted.end,
                )
            read[wanted.key] = key
            named.add(wanted.key)
    return read


def _validate_names_one_label(wanted: Filter, keys: Collection[str]) -> None:
    if wanted.operator is not FilterOperator.EQUAL:
        raise ConstraintCheckError(
            f'`{wanted.key}` names one label, so write `{wanted.key} = "…"`.',
            wanted.position,
            wanted.end,
        )
    if wanted.values[0] not in keys:
        held = ", ".join(f"`{key}`" for key in sorted(keys))
        raise ConstraintCheckError(
            f"The network holds no label `{wanted.values[0]}` of `{wanted.key}`. It holds {held}.",
            wanted.position,
            wanted.end,
        )


def _as_number(value: object) -> float | None:
    """None for a bool, which is an int in Python but never a number a cell holds."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


__all__ = [
    "RunValuesReader",
    "SeriesValuesReader",
    "VersionValues",
    "build_member_series",
    "build_parsed_version_values",
    "build_stepped_inputs",
    "build_version_values",
]
