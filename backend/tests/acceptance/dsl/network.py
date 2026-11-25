from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    CellDimension,
    ComparedChange,
    ConstraintEntry,
    DerivedValueCells,
    DerivedValueChange,
    DerivedValueEntry,
    ExpressionProblem,
    NetworkDriver,
    PreviewMode,
    QuantityCount,
    SliceRefusal,
    VersionChoice,
    Weighting,
)
from tests.acceptance.dsl.project import LISTING_ORDERS, parse_spacing_hours
from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import optional
from tests.acceptance.support.clock import wait_for_next_second

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_COPY = "copy"
_SERIES_ATTRIBUTE = "p_set"
_SERIES_COMPONENT = "load"
_COMPONENT_TYPES = {"load": "Load", "generator": "Generator"}
_SERIES_ATTRIBUTES = {"Load": "p_set", "Generator": "p_max_pu"}
_COMPONENT_TYPE_BY_WORD = {
    "bus": "Bus",
    "buses": "Bus",
    "generator": "Generator",
    "generators": "Generator",
    "global": "Global",
    "link": "Link",
    "load": "Load",
    "loads": "Load",
    "node": "Node",
    "nodes": "Node",
    "process": "Process",
    "tech": "Tech",
    "techs": "Tech",
    "tech node": "TechNode",
    "tech nodes": "TechNode",
}
_NO_COMPONENTS = "no components"
_TAKEN = "the name is taken"
_NO_LONGER_HELD = "the warehouse no longer holds that version"
_VERSIONS: Mapping[str, VersionChoice] = {
    "the network": "current",
    "current version": "current",
    "first version": "first",
    "the version before the network's last change": "before last change",
    "version before its last change": "before last change",
    "the version the modeller read": "read",
    "missing": "missing",
    "the version noted": "noted",
    "the current version": "current",
    "the first version": "first",
    "the version the run saved": "run",
    "a version the network does not hold": "missing",
}
_STATUSES = {"not run": "not_run", "succeeded": "succeeded"}
_STALE = "the network changed since it was read"
_DESCRIPTION_BY_ANOTHER = "changed by another modeller"
_GLOBAL = ("Global", "global")
_TIMESTEP_WEIGHTS = "timestep_weights"
CELL_DIMENSIONS: Mapping[str, tuple[CellDimension, ...]] = {
    "over components": ("components",),
    "over components and time": ("components", "time"),
}
_PREVIEW_MODES: Mapping[str, PreviewMode] = {"derived value": "derived", "constraint": "constraint"}
_PREVIEW_LIMIT = 5
"""The number of components and snapshots a preview shows when the scenario names none."""

_MISFIT_SERIES = "the series does not fit the snapshots"
_HOLDS_A_SERIES = re.compile(r'(?P<component_type>\w+) "(?P<component>[^"]+)" holds a series')
_ORDINAL = re.compile(r"(\d+)(?:st|nd|rd|th)")
_EVERY_NTH = {"second": 2, "third": 3}
_ALL_BUT = "snapshot but "
_NOTHING = "nothing"
_CHANGES: Mapping[str, ComparedChange] = {"added": "added", "removed": "removed"}
_DERIVED_VALUE_CHANGES: Mapping[str, DerivedValueChange] = {
    "added": "added",
    "removed": "removed",
    "unchanged": "unchanged",
}
_SLICE_REFUSALS: Mapping[str, SliceRefusal] = {
    "is not one of the network's snapshots": "not on the axis",
    "comes before a snapshot kept ahead of it": "out of order",
    "is kept twice": "repeated",
    "": "empty",
}


class NetworkDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._snapshots: Sequence[str] = ()
        self._kept: Sequence[int] | None = ()
        self._kept_labels: Sequence[str] = ()
        self._constraint_names: list[str] = []

    @property
    def _driver(self) -> NetworkDriver:
        return self._root.drivers.network

    @property
    def snapshots(self) -> Sequence[str]:
        return self._snapshots

    def hold_snapshots(self, snapshots: Sequence[str]) -> None:
        self._snapshots = snapshots

    def has_series(
        self, component: str, attribute: str | None = None, component_type: str | None = None
    ) -> None:
        held_type = _COMPONENT_TYPES[optional(component_type, default=_SERIES_COMPONENT)]
        self._driver.has_series(
            held_type,
            component,
            optional(attribute, default=_SERIES_ATTRIBUTES[held_type]),
            [10.0 * (index + 1) for index in range(len(self._snapshots))],
        )

    def has_demand(self, load: str, values: Sequence[float]) -> None:
        self._driver.has_series(_COMPONENT_TYPES["load"], load, _SERIES_ATTRIBUTE, values)

    def has_constraint(self, name: str, expression: str) -> None:
        self._driver.has_constraint(name, expression)
        self._constraint_names.append(name)

    def list_constraint_names(self) -> list[str]:
        return list(self._constraint_names)

    def has_constraints(self, table: Sequence[Sequence[str]]) -> None:
        constraints = parse_constraints(table)
        self._driver.has_constraints(constraints)
        self._constraint_names = [held.name for held in constraints]

    def set_constraints(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.set_constraints(parse_constraints(table))

    def set_constraint(self, name: str, expression: str, title: str) -> None:
        self._driver.set_constraints([ConstraintEntry(name, expression)], title)

    def remove_constraints(self) -> None:
        self._driver.set_constraints([])

    def make_with_constraints(self, framework: str, table: Sequence[Sequence[str]]) -> None:
        self._driver.make_with_constraints(
            self._root.project.name,
            self._root.project.network_name,
            framework,
            parse_constraints(table),
        )

    def confirm_constraints(
        self, table: Sequence[Sequence[str]], version: str | None = None
    ) -> None:
        self._driver.confirm_constraints(
            parse_constraints(table), None if version is None else _VERSIONS[version]
        )

    def confirm_no_constraints(self) -> None:
        self._driver.confirm_constraints([], None)

    def confirm_not_made(self) -> None:
        self._driver.confirm_not_listed(self._root.project.name, self._root.project.network_name)

    def confirm_constraint_refused(self, name: str, position: int, end: int, message: str) -> None:
        self._driver.confirm_constraint_refused(
            name, ExpressionProblem("error", message, position, end)
        )

    def confirm_constraints_refused_as_repeated(self, name: str) -> None:
        self._driver.confirm_constraints_refused_as_repeated(name)

    def confirm_constraint_compared(self, name: str, change: str) -> None:
        self._driver.confirm_constraint_compared(name, _DERIVED_VALUE_CHANGES[change])

    def confirm_constraint_changed(self, name: str, fields: str) -> None:
        """``fields`` is as ``description from "old" to "new" and expression from ...``."""
        self._driver.confirm_constraint_changed(name, parse_changed_fields(fields))

    def set_alternating_timestep_weights(self, first: float, second: float) -> None:
        self._driver.set_series(
            *_GLOBAL,
            _TIMESTEP_WEIGHTS,
            [first if index % 2 == 0 else second for index in range(self.count_snapshots())],
        )

    def count_snapshots(self) -> int:
        return self._driver.count_snapshots()

    def read_weighting(self, name: str) -> list[float]:
        return self._driver.read_weighting(name)

    def has_weighting(self, name: str, values: Weighting) -> None:
        self._driver.has_weighting(name, values)

    def has_all_weightings(self, value: float) -> None:
        self._driver.has_all_weightings(value)

    def read(self) -> None:
        self._driver.read()

    def has_read(self) -> None:
        """A later write of the network, or of a component, lands only while the network is
        still at the version read."""
        self._driver.read()
        self._root.component.read()

    def has_description(self, description: str) -> None:
        self._driver.has_description_changed(description)

    def has_description_changed_by_another(self) -> None:
        self._driver.has_description_changed(_DESCRIPTION_BY_ANOTHER)

    def set_weighting(self, name: str, values: Weighting) -> None:
        self._driver.set_weighting(name, values)

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        self._driver.set_all_weightings(value, unsaved=unsaved)

    def slice(self, keep: Sequence[int]) -> None:
        """``keep`` holds the 1-based positions of the snapshots kept."""
        if not self._snapshots:
            raise ValueError("the scenario's network has snapshots the DSL does not know")
        count = len(self._snapshots)
        if any(not 1 <= position <= count for position in keep):
            raise ValueError(f"positions run from 1 to {count}, so {list(keep)} cannot be kept")
        self._slice([self._snapshots[position - 1] for position in keep])

    def slice_every(self, rule: str) -> None:
        """``rule`` is ``third snapshot`` or ``snapshot but the 1st and 301st``."""
        count = len(self._snapshots)
        if rule.startswith(_ALL_BUT):
            left_out = {int(position) for position in _ORDINAL.findall(rule)}
            self.slice([p for p in range(1, count + 1) if p not in left_out])
            return
        step = _EVERY_NTH[rule.split(" ")[0]]
        self.slice(list(range(1, count + 1, step)))

    def slice_to(self, labels: Sequence[str]) -> None:
        self._slice(labels)

    def _slice(self, labels: Sequence[str]) -> None:
        held = list(self._snapshots)
        self._kept_labels = list(labels)
        self._kept = [held.index(label) for label in labels] if set(labels) <= set(held) else None
        self._driver.slice(labels)
        # The driver keeps a refusal rather than raising it, so only the network knows
        # which time axis the next step's positions count along.
        self._snapshots = self._driver.read_timesteps()

    def replace_time_axis(
        self, snapshots: int, spacing: str, weightings: float | None = None
    ) -> None:
        labels = build_snapshots(snapshots, parse_spacing_hours(spacing))
        self._driver.replace_time_axis(labels, weightings)
        self._snapshots = self._driver.read_timesteps()

    def replace_timesteps(self, labels: Sequence[str]) -> None:
        self._driver.replace_time_axis(labels, None)
        self._snapshots = self._driver.read_timesteps()

    def set_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        self._driver.set_series(_COMPONENT_TYPES[component_type], component, attribute, values)

    def remove_series(self, component_type: str, component: str, attribute: str) -> None:
        self._driver.remove_series(_COMPONENT_TYPES[component_type], component, attribute)

    def note_version(self) -> None:
        self._driver.note_version()
        self._root.series.note_version()

    def has_derived_value(self, name: str, expression: str) -> None:
        self._driver.has_derived_values([DerivedValueEntry(name, expression)])

    def has_derived_values(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.has_derived_values(parse_derived_values(table))

    def set_derived_value(self, name: str, expression: str, title: str | None = None) -> None:
        self._driver.set_derived_values([DerivedValueEntry(name, expression)], title)

    def set_derived_values(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.set_derived_values(parse_derived_values(table))

    def remove_derived_values(self) -> None:
        self._driver.set_derived_values([])

    def check_derived_values(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.check_derived_values(parse_derived_values(table))

    def confirm_derived_values(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.confirm_derived_values(parse_derived_values(table))

    def confirm_no_derived_values(self) -> None:
        self._driver.confirm_derived_values([])

    def confirm_current_version_titled(self, title: str) -> None:
        self._driver.confirm_current_version_titled(title)

    def confirm_derived_value_refused(
        self, name: str, position: int, end: int, message: str
    ) -> None:
        self._driver.confirm_derived_value_refused(
            name, ExpressionProblem("error", message, position, end)
        )

    def confirm_derived_values_refused_as_repeated(self, name: str) -> None:
        self._driver.confirm_derived_values_refused_as_repeated(name)

    def check_constraints(self, table: Sequence[Sequence[str]]) -> None:
        self._driver.check_constraints(parse_constraints(table))

    def check_constraint(self, name: str, expression: str) -> None:
        self._driver.check_constraints([ConstraintEntry(name, expression)])

    def confirm_check_counted(self, name: str, table: Sequence[Sequence[str]]) -> None:
        """``table`` names its columns ``quantity``, ``position``, ``variables`` and
        ``constants``."""
        header, *rows = table
        if list(header) != ["quantity", "position", "variables", "constants"]:
            raise ValueError(
                f"a count table names quantity, position, variables and constants, not {header}"
            )
        counts = [
            QuantityCount(quantity, int(position), int(variables), int(constants))
            for quantity, position, variables, constants in rows
        ]
        self._driver.confirm_check_counted(name, counts)

    def confirm_check_counted_one(
        self, name: str, quantity: str, position: int, variables: int, constants: int
    ) -> None:
        self._driver.confirm_check_counted(
            name, [QuantityCount(quantity, position, variables, constants)]
        )

    def confirm_check_counted_nothing(self, name: str) -> None:
        self._driver.confirm_check_counted(name, [])

    def confirm_check_found(self, name: str, position: int, end: int, message: str) -> None:
        self._driver.confirm_check_found(name, [ExpressionProblem("error", message, position, end)])

    def confirm_check_warned(self, name: str, position: int, end: int, message: str) -> None:
        self._driver.confirm_check_found(
            name, [ExpressionProblem("warning", message, position, end)]
        )

    def confirm_check_found_nothing(self, name: str) -> None:
        self._driver.confirm_check_found(name, [])

    def preview(self, reference: str, mode: str, limit: int | None) -> None:
        self._driver.preview(
            reference, _PREVIEW_MODES[mode], optional(limit, default=_PREVIEW_LIMIT)
        )

    def confirm_preview_matched(self, count: int, names: str) -> None:
        self._driver.confirm_preview_matched(count, parse_names(names))

    def confirm_preview_holds(self, listed: str, dimensions: str) -> None:
        self._driver.confirm_preview_holds(
            DerivedValueCells(CELL_DIMENSIONS[dimensions], parse_cell_rows(listed))
        )

    def confirm_preview_holds_no_value(self) -> None:
        self._driver.confirm_preview_holds(None)

    def confirm_preview_snapshots(self, count: int) -> None:
        self._driver.confirm_preview_snapshots(self._snapshots[:count])

    def confirm_preview_refused(self, position: int, end: int, message: str) -> None:
        self._driver.confirm_preview_refused(ExpressionProblem("error", message, position, end))

    def confirm_derived_value_compared(self, name: str, change: str) -> None:
        self._driver.confirm_derived_value_compared(name, _DERIVED_VALUE_CHANGES[change])

    def confirm_derived_value_changed(
        self, name: str, fields: Sequence[tuple[str, str, str]]
    ) -> None:
        self._driver.confirm_derived_value_changed(name, fields)

    def compare(self, from_version: str, to_version: str) -> None:
        self._driver.compare(_VERSIONS[from_version], _VERSIONS[to_version])

    def compare_last_two_versions(self) -> None:
        self._driver.compare("before last change", "current")

    def save_previous_version_again(self) -> None:
        self._driver.save_previous_version_again()

    def restore(self, version: str) -> None:
        self._driver.restore(_VERSIONS[version])

    def restore_previous_version(self) -> None:
        self._driver.restore("before last change")

    def save(self) -> None:
        self._driver.save()

    def confirm_weighting(self, name: str, values: Weighting) -> None:
        self._driver.confirm_weighting(name, values)

    def confirm_all_weightings(self, value: float) -> None:
        self._driver.confirm_all_weightings(value)

    def confirm_copy_weightings(self, value: float) -> None:
        self._driver.confirm_copy_weightings(value)

    def confirm_series_unchanged(
        self, component: str | None = None, component_type: str | None = None
    ) -> None:
        held_type = None
        if component is not None:
            held_type = _COMPONENT_TYPES[optional(component_type, default=_SERIES_COMPONENT)]
        self._driver.confirm_series_unchanged(held_type, component)

    def confirm_new_version(self) -> None:
        self._driver.confirm_new_version()

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_previous_version_weightings(self, value: float) -> None:
        self._driver.confirm_previous_version_weightings(value)

    def confirm_slice_saved(self) -> None:
        self._driver.confirm_new_version()

    def confirm_slice_refused(self, label: str, reason: str) -> None:
        self._driver.confirm_slice_refused(_SLICE_REFUSALS[reason], label)

    def confirm_timesteps(self, labels: Sequence[str]) -> None:
        self._driver.confirm_timesteps(labels)

    def confirm_timesteps_kept(self) -> None:
        self._driver.confirm_timesteps(self._kept_labels)

    def confirm_series_cut(self) -> None:
        if self._kept is None:
            raise ValueError(f"the slice named {self._kept_labels}, not all on the time axis")
        self._driver.confirm_series_cut(self._kept)

    def confirm_no_series(self, component_type: str, component: str, attribute: str) -> None:
        self._driver.confirm_series(
            *self._find_network(None, None),
            (_COMPONENT_TYPES[component_type], component, attribute),
            None,
        )

    def confirm_not_run(self) -> None:
        self._driver.confirm_not_run()

    def confirm_results_name_no_run(self) -> None:
        self._driver.confirm_results_name_no_run()

    def confirm_results_unreadable(self, version: str | None = None) -> None:
        self._driver.confirm_results_unreadable(None if version is None else _VERSIONS[version])

    def confirm_results_cover(
        self, snapshots: Sequence[str] | None, version: str | None = None
    ) -> None:
        """None for ``snapshots`` checks only that the results can be read, and for
        ``version`` reads the network's results rather than one version's."""
        self._driver.confirm_results_cover(
            None if version is None else _VERSIONS[version], snapshots
        )

    def confirm_results_from(self, version: str) -> None:
        self._driver.confirm_results_from(_VERSIONS[version])

    def confirm_restored_from(self, version: str) -> None:
        self._driver.confirm_restored_from(_VERSIONS[version])

    def confirm_component_compared(self, component_type: str, name: str, change: str) -> None:
        self._driver.confirm_component_compared(
            _COMPONENT_TYPE_BY_WORD[component_type], name, _CHANGES[change]
        )

    def confirm_component_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, str, str]]
    ) -> None:
        """Each field is its name and the values before and after, ``nothing`` for none."""
        self._driver.confirm_component_changed(
            _COMPONENT_TYPE_BY_WORD[component_type],
            name,
            [(field, _parse_value(before), _parse_value(after)) for field, before, after in fields],
        )

    def confirm_comparison_counts(self, added: int, removed: int, changed: int) -> None:
        self._driver.confirm_comparison_counts(added, removed, changed)

    def confirm_series_compared(
        self,
        component_type: str,
        component: str,
        attribute: str,
        change: str,
        length: int,
    ) -> None:
        self._driver.confirm_series_compared(
            (_COMPONENT_TYPES[component_type], component, attribute), _CHANGES[change], length
        )

    def confirm_series_changed(
        self, component_type: str, component: str, attribute: str, before: int, after: int
    ) -> None:
        self._driver.confirm_series_changed(
            (_COMPONENT_TYPES[component_type], component, attribute), before, after
        )

    def confirm_timesteps_compared(
        self, before: tuple[int, str, str], after: tuple[int, str, str]
    ) -> None:
        """Each side is the count of snapshots, then the first and the last label."""
        self._driver.confirm_timesteps_compared(before, after)

    def confirm_description_compared(self, before: str, after: str) -> None:
        self._driver.confirm_description_compared(before, after)

    def confirm_no_difference(self) -> None:
        self._driver.confirm_no_difference()

    def confirm_slice_warned(self, text: str) -> None:
        self._driver.confirm_slice_warned(text)

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None:
        self._driver.confirm_comparison_changed(weighting, from_summary, to_summary)

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None = None) -> None:
        self._driver.confirm_comparison_unchanged(weightings)

    def confirm_refused(self, reason: str) -> None:
        if reason == _STALE:
            self._driver.confirm_refused_as_stale()
            return
        if reason == _MISFIT_SERIES:
            self._driver.confirm_refused_as_misfit_series()
            return
        holding = _HOLDS_A_SERIES.fullmatch(reason)
        if holding is not None:
            held_type = _COMPONENT_TYPES[holding["component_type"]]
            self._driver.confirm_refused_as_holding_series(
                (held_type, holding["component"], _SERIES_ATTRIBUTES[held_type])
            )
            return
        self._driver.confirm_refused(reason)

    def confirm_not_refused(self) -> None:
        self._driver.confirm_not_refused()

    def copy(
        self,
        name: str = _COPY,
        project: str | None = None,
        version: str = "the network",
        title: str | None = None,
        description: str | None = None,
    ) -> None:
        self._driver.copy(
            None if project is None else self._root.project.find_name(project),
            self._root.project.find_network_name(name, project),
            _VERSIONS[version],
            title,
            optional(description, default=""),
        )

    def describe(
        self,
        description: str,
        network: str | None = None,
        project: str | None = None,
        *,
        later: bool = False,
    ) -> None:
        if later:
            wait_for_next_second()
        self._driver.describe(*self._find_network(network, project), description)

    def rename(self, new_name: str) -> None:
        self._driver.rename(new_name)
        self._root.project.hold_network_name(new_name)

    def delete(self) -> None:
        self._driver.delete()

    def read_version(self, version: str) -> None:
        self._driver.read_version(_VERSIONS[version])

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        self._driver.confirm_version_read_holds(
            _COMPONENT_TYPE_BY_WORD[component_type], name, held=held
        )

    def confirm_refused_as_missing_version(self) -> None:
        self._driver.confirm_refused_as_missing_version()

    def confirm_version_read_updated_when_saved(self) -> None:
        self._driver.confirm_version_read_updated_when_saved()

    def confirm_copy_refused(self, reason: str) -> None:
        self._confirm_refused_as(reason)

    def confirm_rename_refused(self, reason: str) -> None:
        self._confirm_refused_as(reason)

    def _confirm_refused_as(self, reason: str) -> None:
        if reason == _STALE:
            self._driver.confirm_refused_as_stale()
        elif reason == _TAKEN:
            self._driver.confirm_refused_as_taken()
        elif reason == _NO_LONGER_HELD:
            self._driver.confirm_refused_as_missing_version()
        else:
            raise ValueError(f"no refusal is known as {reason!r}")

    def confirm_series_values(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        self._driver.confirm_series(
            *self._find_network(None, None),
            (_COMPONENT_TYPE_BY_WORD[component_type], component, attribute),
            values,
        )

    def confirm_demand(
        self, load: str, network: str, project: str | None, values: Sequence[float] | None
    ) -> None:
        self._driver.confirm_series(
            *self._find_network(network, project),
            (_COMPONENT_TYPES[_SERIES_COMPONENT], load, _SERIES_ATTRIBUTE),
            values,
        )

    def confirm_not_solved(self, network: str, project: str | None) -> None:
        self._driver.confirm_not_solved(*self._find_network(network, project))

    def confirm_results_readable(self) -> None:
        self._driver.confirm_results_cover(None, None)

    def confirm_first_version_titled(self, network: str, project: str | None, title: str) -> None:
        self._driver.confirm_first_version(
            *self._find_network(network, project), title, None, copied_from_source=False
        )

    def confirm_first_version_described(
        self, network: str, project: str | None, description: str
    ) -> None:
        self._driver.confirm_first_version(
            *self._find_network(network, project), None, description, copied_from_source=False
        )

    def confirm_first_version_copied(self, network: str, project: str | None) -> None:
        self._driver.confirm_first_version(
            *self._find_network(network, project), None, None, copied_from_source=True
        )

    def confirm_later_versions_not_copied(self, network: str, project: str | None) -> None:
        self._driver.confirm_later_versions_not_copied(*self._find_network(network, project))

    def confirm_no_version_copied(self, network: str, project: str | None) -> None:
        self._driver.confirm_no_version_copied(*self._find_network(network, project))

    def confirm_only_first_version(self, network: str, project: str | None) -> None:
        self._driver.confirm_only_first_version(*self._find_network(network, project))

    def confirm_snapshots_of_network(self, network: str, project: str | None) -> None:
        if not self._snapshots:
            raise ValueError("the scenario's network has snapshots the DSL does not know")
        self._driver.confirm_network_timesteps(
            *self._find_network(network, project), self._snapshots
        )

    def confirm_description(self, network: str, project: str | None, description: str) -> None:
        self._driver.confirm_description(*self._find_network(network, project), description)

    def confirm_listed(self, network: str, description: str | None, counts: str | None) -> None:
        self._driver.confirm_listed(
            self._root.project.name,
            network,
            description,
            None if counts is None else _parse_counts(counts),
        )

    def confirm_not_listed(self, network: str) -> None:
        self._driver.confirm_not_listed(self._root.project.name, network)

    def confirm_counts(self, network: str, counts: str) -> None:
        self._driver.confirm_counts(self._root.project.name, network, _parse_counts(counts))

    def confirm_rename_kept_versions(self, network: str, title: str) -> None:
        if network != self._root.project.network_name:
            raise ValueError(f"the scenario renamed its network to {network!r}, not another")
        self._driver.confirm_rename_kept_versions(title)

    def confirm_listed_order(self, order: str, networks: Sequence[tuple[str | None, str]]) -> None:
        self._driver.confirm_listed_order(
            LISTING_ORDERS[order],
            [self._find_network(network, project) for project, network in networks],
        )

    def confirm_listed_snapshots(self, network: str, count: int) -> None:
        self._driver.confirm_listed_snapshots(self._root.project.name, network, count)

    def confirm_listed_status(self, network: str, status: str) -> None:
        self._driver.confirm_listed_status(self._root.project.name, network, _STATUSES[status])

    def confirm_listed_unfinished_run(self, network: str, status: str | None) -> None:
        self._driver.confirm_listed_unfinished_run(self._root.project.name, network, status)

    def _find_network(self, network: str | None, project: str | None) -> tuple[str, str]:
        """None for ``network`` is the scenario's network, and for ``project`` its project."""
        if network is None:
            return self._root.project.find_name(project), self._root.project.network_name
        return (
            self._root.project.find_name(project),
            self._root.project.find_network_name(network, project),
        )


def parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def parse_cell_rows(listed: str) -> dict[str | None, list[float]]:
    """``gas_north: 20 then 20, gas_south: 0 then 0``, keyed by component."""
    rows: dict[str | None, list[float]] = {}
    for entry in listed.split(", "):
        component, values = entry.rsplit(":", 1)
        rows[component.strip()] = [float(value) for value in values.split(" then ")]
    return rows


def parse_constraints(table: Sequence[Sequence[str]]) -> list[ConstraintEntry]:
    """``table`` names its columns in its first row: ``name`` and ``expression``, and
    ``description`` where the scenario sets it."""
    header, *rows = table
    return [ConstraintEntry(**dict(zip(header, row, strict=True))) for row in rows]


def parse_derived_values(table: Sequence[Sequence[str]]) -> list[DerivedValueEntry]:
    """``table`` names its columns in its first row: ``name`` and ``expression``, and
    ``unit`` and ``description`` where the scenario sets them."""
    header, *rows = table
    return [DerivedValueEntry(**dict(zip(header, row, strict=True))) for row in rows]


_CHANGED_FIELD = re.compile(r'(?P<field>\w+) from "(?P<before>.*?)" to "(?P<after>.*?)"(?=$| and )')


def parse_changed_fields(text: str) -> list[tuple[str, str, str]]:
    parsed = []
    position = 0
    while True:
        match = _CHANGED_FIELD.match(text, position)
        if match is None:
            raise ValueError(
                f"{text[position:]!r} is not a field changed from one value to another"
            )
        parsed.append((match["field"], match["before"], match["after"]))
        if match.end() == len(text):
            return parsed
        position = match.end() + len(" and ")


def _parse_value(text: str) -> float | None:
    return None if text == _NOTHING else float(text)


def _parse_counts(text: str) -> dict[str, int]:
    """``2 buses and 1 generator``, or ``no components``, keyed by component type."""
    if text == _NO_COMPONENTS:
        return {}
    counts: dict[str, int] = {}
    for part in text.replace(" and ", ", ").split(", "):
        count, word = part.split(" ", 1)
        counts[_COMPONENT_TYPE_BY_WORD[word]] = int(count)
    return counts
