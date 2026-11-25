from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal, Protocol

if TYPE_CHECKING:
    from pathlib import Path

    from pydantic import JsonValue

    from tests.acceptance.dsl.templates import NetworkTemplate

Weighting = float | Sequence[float]
"""One value for every snapshot, or one value for each snapshot."""

SeriesKey = tuple[str, str, str]
"""A component type, a component name and an attribute."""

ComponentRefusal = Literal["taken", "stale", "not held", "invalid value"]
"""Why a component edit is refused: the component's type already holds the new name, the
network changed since the modeller read it, the network does not hold the component named,
or a value is not one its attribute takes."""

AttributeRefusal = Literal[
    "missing", "unknown", "not series-capable", "takes no curve", "breakpoint twice"
]
"""Why one attribute of a component is refused: the framework requires it and fills nothing
for it, the component has no attribute of that name, its value may not vary over time, it
takes no curve, or its curve names one breakpoint twice."""

EditKind = Literal["add", "change", "rename", "remove", "remove with dependents"]

WarningKind = Literal["names nothing", "below zero", "not rising"]
"""What a write or an import warns of: a reference that names no component the network
holds, a capacity set below zero, or a curve whose breakpoints do not rise."""

Curve = Sequence[tuple[float, float]]
"""A curve's breakpoints in the order held, each an output and the value there."""

HandleEditKind = Literal["set", "set curve", "clear", "read value", "read curve", "read component"]


@dataclass(frozen=True)
class ComponentEdit:
    """One edit of a change. ``attributes`` holds what an ``add`` or a ``change`` sets, and a
    list value is a series; a ``rename`` holds the new name under ``name``. ``cleared`` names
    the attributes a ``change`` clears."""

    kind: EditKind
    component_type: str
    name: str
    attributes: Mapping[str, object] = field(default_factory=dict)
    cleared: Sequence[str] = ()


@dataclass(frozen=True)
class HandleEdit:
    """One call on a component's handle. ``values`` holds what a ``set`` or a ``set curve``
    writes, and a mapping value is a curve; ``attributes`` names what a ``clear`` empties or
    a read reads."""

    kind: HandleEditKind
    values: Mapping[str, object] = field(default_factory=dict)
    attributes: Sequence[str] = ()


GivenIndex = Literal["labels", "hours", "positions", "pairs"]
"""How a notebook indexes a Series it builds: by the labels named, by the hours from the
first one named, by position, or by pairs of labels."""


@dataclass(frozen=True)
class GivenSeries:
    """A pandas Series as a notebook builds one, or with ``is_table`` a table of one column.
    ``labels`` holds the index labels, or for ``hours`` the first hour."""

    values: tuple[object, ...]
    index: GivenIndex
    labels: tuple[str, ...] = ()
    is_table: bool = False


ValueRefusalCause = Literal[
    "count",
    "index",
    "no snapshots",
    "not one series",
    "not snapshots",
    "not series-capable",
    "unknown",
    "framework",
    "curve",
    "not a number",
]
"""Why a call on the network object refuses one value: a list or Series of the wrong
length, a Series index that differs from the snapshots, a Series before the network has
snapshots, a table, an index whose labels are not snapshots, a value that may not vary over
time, a name the type does not declare, a value the framework's model refuses, a curve given
as a value, or a text where a number belongs."""


@dataclass(frozen=True)
class ValueRefusal:
    """One value a call refused. ``counts`` holds a ``count`` refusal's value and snapshot
    counts. ``label`` holds an ``index`` refusal's first differing label, its position and
    the snapshot there, when the scenario names them."""

    attribute: str
    cause: ValueRefusalCause
    counts: tuple[int, int] | None = None
    label: tuple[str, int, str] | None = None


@dataclass(frozen=True)
class WriteWarning:
    """``location`` is as ``Generator.g.carrier``. A ``below zero`` warning names ``value``."""

    kind: WarningKind
    location: str
    value: float | None = None


@dataclass(frozen=True)
class RuleBroken:
    """One problem a refused write names: ``location`` is as ``TechNode.ccgt@region1.name``,
    and ``message`` is the start of what the system says."""

    location: str
    message: str


ImportRefusal = Literal["not a network file", "snapshots not one list", "not representable"]


@dataclass(frozen=True)
class FileWarning:
    """``location`` is as ``Generator.g0.p_nom``. The warning's message holds each of
    ``texts``. ``value_left_out`` marks a value the framework refused."""

    location: str
    texts: tuple[str, ...]
    value_left_out: bool = False


@dataclass(frozen=True)
class DerivedValueEntry:
    name: str
    expression: str
    unit: str = ""
    description: str = ""


@dataclass(frozen=True)
class ConstraintEntry:
    name: str
    expression: str
    description: str = ""


@dataclass(frozen=True)
class QuantityCount:
    """How many of the components that one quantity of a constraint names are variables of
    the solve, and how many are constants, with where the quantity starts."""

    quantity: str
    position: int
    variables: int
    constants: int


ProblemSeverity = Literal["error", "warning"]


@dataclass(frozen=True)
class ExpressionProblem:
    """``position`` and ``end`` count the characters of the expression from 0, ``end``
    just past the last character the problem is about."""

    severity: ProblemSeverity
    message: str
    position: int
    end: int


DerivedValueChange = Literal["added", "removed", "unchanged"]

CellDimension = Literal["components", "time"]


@dataclass(frozen=True)
class DerivedValueCells:
    """What a derived value works out to. ``rows`` holds each row's value at each snapshot
    where ``dimensions`` holds time, or its total where it does not, keyed by the row's
    component, or by None where there is no component dimension. A row ``rows`` leaves out
    holds no value. A NaN matches a NaN."""

    dimensions: tuple[CellDimension, ...]
    rows: Mapping[str | None, Sequence[float]]


@dataclass(frozen=True)
class ConstraintNumbers:
    """A single-row constraint's result. None for a number the result holds none of."""

    name: str
    value: float | None
    slack: float | None
    dual: float | None
    binding: bool


@dataclass(frozen=True)
class GlobalConstraintNumbers(ConstraintNumbers):
    is_applied: bool
    detail: str | None


@dataclass(frozen=True)
class ConstraintRow:
    """One row of a constraint's result by cell. ``component`` is its type and name, or None
    where the constraint has no component dimension. ``values`` holds its value at each
    snapshot, None for a gap, or is None where the constraint does not keep time."""

    component: tuple[str, str] | None
    total: float
    values: tuple[float | None, ...] | None


PreviewMode = Literal["derived", "constraint"]
"""What a preview reads as: a derived value reads inputs and outputs, a constraint inputs
only."""

ComponentReference = tuple[str, str, str]
"""A component type, a component name and the attribute that holds the reference."""

ReferrerKind = Literal["needs", "names"]
"""How a referrer refers to a component: by a reference the framework requires, or by one
it does not."""


VersionChoice = Literal["current", "first", "before last change", "read", "noted", "run", "missing"]
"""A version of the network a driver holds. ``read`` is the version ``read`` read, ``noted``
the version ``note_version`` noted, ``run`` the version the last successful run saved, and
``missing`` an id the network does not hold."""

ComparedChange = Literal["added", "removed"]

SliceRefusal = Literal["not on the axis", "out of order", "repeated", "empty"]
"""Why a slice was refused: a label kept is not on the network's axis, comes before a label
kept ahead of it, is kept twice, or nothing is kept."""

UNASSIGNED_PROJECT = "_unassigned"
"""The name the API gives the unassigned project. The library names it ``""``."""

ListingOrder = Literal["name", "last updated first", "last updated last"]

SeriesRefusal = Literal["version", "network", "series", "component", "results"]
"""Why a series read, list or sheet is refused: the network holds no such version, the
project no such network, the network no such series, no such component, or, for a read of
outputs, the version read holds no results."""

SnapshotWindow = tuple[int, int | None]
"""The position of the first snapshot a read covers, and how many it covers; None covers
every snapshot from the first."""


@dataclass(frozen=True)
class SeriesNarrowing:
    """Which series a read or a list keeps. Each field keeps the series naming one of its
    values, an empty field keeps every series, and the fields combine."""

    component_types: Sequence[str] = ()
    attributes: Sequence[str] = ()
    components: Sequence[str] = ()


SeriesChangeRefusalKind = Literal["not a component", "cannot vary", "wrong length"]


@dataclass(frozen=True)
class SeriesChangeRefusal:
    """Why one series of a change is refused: the network holds no such component, the
    attribute cannot vary over time, or the series holds ``length`` values for a network of
    ``snapshots``."""

    kind: SeriesChangeRefusalKind
    length: int = 0
    snapshots: int = 0


SubmissionRefusal = Literal["unknown method", "no project", "no network", "key used", "no results"]
"""Why a run submission is refused: the network's framework declares no such method, the
project or the network does not exist, the idempotency key was used for another run, or the
method needs results the version does not hold."""

ResultsRefusal = Literal["not succeeded", "inputs changed", "cancelled"]
"""Why a run's results are refused: the run has not succeeded, its method changes the
inputs and writes no results, or the run was cancelled."""

CancelRefusal = Literal["finished"]
"""Why a cancel is refused: the run has already succeeded or failed."""

VersionFinding = Literal["solved", "succeeded", "by run", "by version solved"]
"""A filter of a network's versions: solved ones, those whose status is succeeded, those a
run saved, and those saved from the version a run solved."""


class ProjectDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found."""

    def has_project(self, project: str) -> None: ...

    def rename(self, project: str, new_name: str) -> None: ...

    def confirm_listed_order(self, order: ListingOrder, projects: Sequence[str]) -> None:
        """Every project's listing, narrowed to ``projects``, holds them in this order."""
        ...

    def confirm_counts(self, project: str, networks: int) -> None:
        """The project, read alone and listed, counts ``networks``, and was last updated at
        the later of its own update and its networks' last updates."""
        ...


class NetworkDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's network: the set-up methods name it, and every later
    call acts on it."""

    def has_network(
        self,
        project: str,
        network: str,
        framework: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None: ...

    def has_network_from_template(
        self, project: str, network: str, template: NetworkTemplate
    ) -> None: ...

    def has_network_from_before(
        self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]
    ) -> None:
        """The network is already in the warehouse, saved before snapshot weightings, holding
        ``series``."""
        ...

    def has_imported_network(self, project: str, network: str) -> None:
        """The network is already in the project, imported by the import driver."""
        ...

    def has_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None: ...

    def set_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        """A refusal is kept for ``confirm_refused``, not raised."""
        ...

    def has_constraint(self, name: str, expression: str) -> None:
        """Adds the constraint after those the network holds."""
        ...

    def has_weighting(self, name: str, values: Weighting) -> None: ...

    def has_all_weightings(self, value: float) -> None: ...

    def read(self) -> None:
        """The modeller's later writes send the version read as the version they expect."""
        ...

    def has_description_changed(self, description: str) -> None:
        """Another modeller's write, which expects no version."""
        ...

    def set_weighting(self, name: str, values: Weighting) -> None:
        """A refusal is kept for ``confirm_refused``, not raised."""
        ...

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        """``unsaved`` sets them on the network object and leaves the save to ``save``. A
        refusal is kept for ``confirm_refused``, not raised."""
        ...

    def slice(self, keep: Sequence[str]) -> None:
        """``keep`` holds the labels of the snapshots kept. Sends the version ``read`` read
        as the version expected, and keeps a refusal, not raises it."""
        ...

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        """Sends the version ``read`` read as the version expected, and keeps a refusal,
        not raises it."""
        ...

    def remove_series(self, component_type: str, component: str, attribute: str) -> None: ...

    def note_version(self) -> None:
        """Notes the network's current version, for a later call to name as ``noted``."""
        ...

    def has_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None: ...

    def set_derived_values(
        self, derived_values: Sequence[DerivedValueEntry], title: str | None = None
    ) -> None:
        """Replaces the network's derived values with ``derived_values``. None for ``title``
        is the driver's own. A refusal is kept for the refusal checks, not raised."""
        ...

    def check_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        """Checks ``derived_values`` against the network's current version, as a save
        would, for ``confirm_check_found``."""
        ...

    def preview(self, reference: str, mode: PreviewMode, limit: int) -> None:
        """Previews what the first reference in ``reference`` reads on the network, for the
        ``confirm_preview_`` checks."""
        ...

    def compare(self, from_version: VersionChoice, to_version: VersionChoice) -> None:
        """A refusal is kept for ``confirm_refused_as_missing_version``, not raised."""
        ...

    def save_previous_version_again(self) -> None:
        """Saves the parent of the current version as it is, so the save is on a branch
        beside the version it displaced."""
        ...

    def restore(self, version: VersionChoice) -> None:
        """Sends the version ``read`` read as the version expected, and keeps a refusal,
        not raises it."""
        ...

    def copy(
        self,
        to_project: str | None,
        to_name: str,
        version: VersionChoice,
        title: str | None,
        description: str,
    ) -> None:
        """None for ``to_project`` is the project of the network the driver holds. A refusal
        is kept for ``confirm_refused_as_taken`` or ``confirm_refused_as_missing_version``,
        not raised."""
        ...

    def has_other_network(
        self, project: str, network: str, framework: str, description: str
    ) -> None:
        """An empty network. The driver holds it only when it holds no network yet."""
        ...

    def describe(self, project: str, network: str, description: str) -> None:
        """For the network the driver holds, sends the version ``read`` read as the version
        expected, and keeps a refusal for ``confirm_refused_as_stale``."""
        ...

    def rename(self, new_name: str) -> None:
        """The driver then holds the network under ``new_name``. Sends the version ``read``
        read as the version expected, and keeps a refusal, not raises it."""
        ...

    def delete(self) -> None: ...

    def read_version(self, version: VersionChoice) -> None:
        """A refusal is kept for ``confirm_refused_as_missing_version``, not raised."""
        ...

    def save(self) -> None: ...

    def count_snapshots(self) -> int: ...

    def read_timesteps(self) -> list[str]: ...

    def read_weighting(self, name: str) -> list[float]: ...

    def confirm_weighting(self, name: str, values: Weighting) -> None: ...

    def confirm_all_weightings(self, value: float) -> None: ...

    def confirm_copy_weightings(self, value: float) -> None: ...

    def confirm_series_unchanged(self, component_type: str | None, component: str | None) -> None:
        """None for both checks every series the network held when the scenario began."""
        ...

    def confirm_new_version(self) -> None: ...

    def confirm_no_new_version(self) -> None: ...

    def confirm_previous_version_weightings(self, value: float) -> None: ...

    def confirm_slice_warned(self, text: str) -> None: ...

    def confirm_slice_refused(self, refusal: SliceRefusal, label: str) -> None:
        """The slice was refused for ``refusal``, naming ``label``. ``empty`` names none."""
        ...

    def confirm_refused_as_misfit_series(self) -> None:
        """A series was refused for holding a number of values other than the snapshots'."""
        ...

    def confirm_refused_as_holding_series(self, key: SeriesKey) -> None:
        """The snapshots were refused while the network holds input series, and the refusal
        names the series under ``key``."""
        ...

    def confirm_timesteps(self, snapshots: Sequence[str]) -> None: ...

    def confirm_series_cut(self, kept: Sequence[int]) -> None:
        """Every series the network held when the scenario began now holds only its values
        at the 0-based positions ``kept``."""
        ...

    def confirm_not_run(self) -> None: ...

    def confirm_results_name_no_run(self) -> None: ...

    def confirm_results_unreadable(self, version: VersionChoice | None) -> None:
        """None checks the network's results, and a version that version's own."""
        ...

    def confirm_results_cover(
        self, version: VersionChoice | None, snapshots: Sequence[str] | None
    ) -> None:
        """The results can be read, over ``snapshots`` unless it is None. None for
        ``version`` reads the network's results, and a version reads that version's own."""
        ...

    def confirm_results_from(self, version: VersionChoice) -> None:
        """The network's results are those ``version`` holds."""
        ...

    def confirm_restored_from(self, version: VersionChoice) -> None: ...

    def confirm_component_compared(
        self, component_type: str, name: str, change: ComparedChange
    ) -> None: ...

    def confirm_component_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        """``fields`` holds every field that changed, as its name and the values before and
        after, with None for a value the component did not set."""
        ...

    def confirm_comparison_counts(self, added: int, removed: int, changed: int) -> None:
        """The components the comparison counts as added, removed and changed."""
        ...

    def confirm_series_compared(self, key: SeriesKey, change: ComparedChange, length: int) -> None:
        """``length`` is the number of values the series holds."""
        ...

    def confirm_series_changed(self, key: SeriesKey, before: int, after: int) -> None:
        """``before`` and ``after`` are the numbers of values the series holds."""
        ...

    def confirm_timesteps_compared(
        self, before: tuple[int, str, str], after: tuple[int, str, str]
    ) -> None:
        """The comparison finds the snapshots changed. Each side is the count of snapshots,
        then the first and the last label."""
        ...

    def confirm_description_compared(self, before: str, after: str) -> None: ...

    def confirm_no_difference(self) -> None:
        """The comparison finds no difference in the components, series, snapshots,
        description, constraints or derived values."""
        ...

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None: ...

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None) -> None:
        """None checks every weighting the comparison lists."""
        ...

    def confirm_refused(self, reason: str) -> None: ...

    def confirm_refused_as_stale(self) -> None:
        """The write expected a version the network has since moved on from."""
        ...

    def confirm_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        """The network holds exactly ``derived_values``, in this order."""
        ...

    def confirm_current_version_titled(self, title: str) -> None: ...

    def confirm_derived_value_refused(self, name: str, problem: ExpressionProblem) -> None:
        """The last change of the derived values was refused, and ``problem`` is the only
        problem it names for ``name``. The message found starts with ``problem``'s, as a
        message may go on to list what the network offers."""
        ...

    def confirm_derived_values_refused_as_repeated(self, name: str) -> None:
        """The last change of the derived values was refused because two of them share
        ``name``, whatever its case."""
        ...

    def confirm_check_found(self, name: str, problems: Sequence[ExpressionProblem]) -> None:
        """The last check found exactly ``problems`` for ``name``."""
        ...

    def confirm_preview_matched(self, count: int, names: Sequence[str]) -> None:
        """The last preview matched ``count`` components and showed ``names``, in this
        order."""
        ...

    def confirm_preview_holds(self, cells: DerivedValueCells | None) -> None:
        """The last preview holds ``cells``, with no problem. None checks that it holds no
        value and no problem."""
        ...

    def confirm_preview_snapshots(self, snapshots: Sequence[str]) -> None:
        """The last preview covers exactly ``snapshots``."""
        ...

    def confirm_preview_refused(self, problem: ExpressionProblem) -> None:
        """The last preview holds no value and answers ``problem``."""
        ...

    def confirm_derived_value_compared(self, name: str, change: DerivedValueChange) -> None:
        """``unchanged`` checks that the comparison lists ``name`` nowhere."""
        ...

    def confirm_derived_value_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        """``fields`` holds every field that changed, as its name and the values before and
        after."""
        ...

    def has_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        """Replaces the constraints the network holds with ``constraints``."""
        ...

    def set_constraints(
        self, constraints: Sequence[ConstraintEntry], title: str | None = None
    ) -> None:
        """Replaces the network's constraints, while it is still at the version read, if the
        modeller read one. A refusal is kept, not raised."""
        ...

    def make_with_constraints(
        self, project: str, network: str, framework: str, constraints: Sequence[ConstraintEntry]
    ) -> None:
        """Makes a network with no components or snapshots, holding ``constraints``. A
        refusal is kept, not raised."""
        ...

    def confirm_constraints(
        self, constraints: Sequence[ConstraintEntry], version: VersionChoice | None
    ) -> None:
        """The network holds exactly ``constraints``, in this order, at ``version``, or at its
        current version with None."""
        ...

    def confirm_constraint_refused(self, name: str, problem: ExpressionProblem) -> None:
        """The last write was refused at constraint ``name`` with ``problem`` alone, its
        message starting with ``problem``'s."""
        ...

    def confirm_constraints_refused_as_repeated(self, name: str) -> None:
        """The last write was refused because two constraints share ``name``, in any case."""
        ...

    def check_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        """Checks ``constraints`` against the network's current version, as a save would,
        for ``confirm_check_found`` and ``confirm_check_counted``."""
        ...

    def confirm_check_counted(self, name: str, counts: Sequence[QuantityCount]) -> None:
        """The last check counted exactly ``counts`` for constraint ``name``, in this order."""
        ...

    def confirm_constraint_compared(self, name: str, change: DerivedValueChange) -> None: ...

    def confirm_constraint_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        """``fields`` holds every field that changed, as its name and the values before and
        after."""
        ...

    def confirm_not_refused(self) -> None: ...

    def confirm_refused_as_taken(self) -> None:
        """The project already holds a network of the name asked for."""
        ...

    def confirm_refused_as_missing_version(self) -> None: ...

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None: ...

    def confirm_version_read_updated_when_saved(self) -> None: ...

    def confirm_series(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        values: Sequence[float] | None,
    ) -> None:
        """None checks that the network holds no series under ``key``."""
        ...

    def confirm_not_solved(self, project: str, network: str) -> None: ...

    def confirm_first_version(
        self,
        project: str,
        network: str,
        title: str | None,
        description: str | None,
        *,
        copied_from_source: bool,
    ) -> None:
        """None skips that check. ``copied_from_source`` checks that the first version names
        the version ``copy_as`` copied."""
        ...

    def confirm_later_versions_not_copied(self, project: str, network: str) -> None: ...

    def confirm_no_version_copied(self, project: str, network: str) -> None: ...

    def confirm_only_first_version(self, project: str, network: str) -> None: ...

    def confirm_description(self, project: str, network: str, description: str) -> None: ...

    def confirm_network_timesteps(
        self, project: str, network: str, snapshots: Sequence[str]
    ) -> None: ...

    def confirm_listed(
        self,
        project: str,
        network: str,
        description: str | None,
        counts: Mapping[str, int] | None,
    ) -> None:
        """The project's listing holds the network. None skips that check. ``counts`` is
        keyed by component type."""
        ...

    def confirm_not_listed(self, project: str, network: str) -> None: ...

    def confirm_counts(self, project: str, network: str, counts: Mapping[str, int]) -> None:
        """``counts`` is keyed by component type, and names every type the network holds."""
        ...

    def confirm_rename_kept_versions(self, title: str) -> None:
        """The network holds every version it held before the rename, and one more, titled
        ``title``."""
        ...

    def confirm_listed_order(
        self, order: ListingOrder, networks: Sequence[tuple[str, str]]
    ) -> None:
        """Every project's networks, narrowed to the projects of ``networks``, are these
        project and network names in this order."""
        ...

    def confirm_listed_snapshots(self, project: str, network: str, count: int) -> None: ...

    def confirm_listed_status(self, project: str, network: str, status: str) -> None: ...

    def confirm_listed_unfinished_run(self, project: str, network: str, status: str | None) -> None:
        """None checks that the network is listed with no unfinished run."""
        ...


class ComponentDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver keeps the refusal and the warnings of its last write, and the versions the
    network held before it, for the checks that follow. A write after ``read`` lands only
    while the network is still at the version read."""

    def has_component(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None: ...

    def has_values(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        values: Mapping[str, object],
    ) -> None:
        """A list value is a series and a mapping value is a curve."""
        ...

    def read(self, project: str, network: str) -> None: ...

    def rename(
        self, project: str, network: str, component_type: str, name: str, new_name: str
    ) -> None:
        """A refusal is kept for ``confirm_refused``, not raised."""
        ...

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        """A refusal is kept, not raised."""
        ...

    def change(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: Sequence[str],
    ) -> None:
        """Sets ``attributes`` and clears the attributes ``cleared`` names. A refusal is kept,
        not raised."""
        ...

    def remove(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        *,
        with_dependents: bool = False,
    ) -> None:
        """Without ``with_dependents``, a component another one needs is refused. A refusal
        is kept, not raised."""
        ...

    def save_edits(self, project: str, network: str, edits: Sequence[ComponentEdit]) -> None:
        """Saves every edit as one change, or none of them. A refusal is kept, not raised."""
        ...

    def read_referrers(self, project: str, network: str, component_type: str, name: str) -> None:
        """Keeps what refers to the component for the checks that follow."""
        ...

    def confirm_present(
        self, project: str, network: str, component_type: str, name: str
    ) -> None: ...

    def confirm_absent(
        self, project: str, network: str, component_type: str, name: str
    ) -> None: ...

    def confirm_refers_to(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        value: object,
    ) -> None:
        """The component's ``attribute``, such as ``bus2`` or ``carrier``, holds ``value``."""
        ...

    def confirm_unset(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        """The component holds no value of its own for ``attribute``."""
        ...

    def confirm_holds_only(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Sequence[str],
    ) -> None:
        """The component holds a value of its own for each of ``attributes`` and for no
        other attribute."""
        ...

    def confirm_curve(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        curve: Curve | None,
    ) -> None:
        """The component's ``attribute`` holds ``curve``, in its order, or holds no curve."""
        ...

    def confirm_no_single_value(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None: ...

    def confirm_new_version(self) -> None:
        """The network holds one version more than before the last write."""
        ...

    def confirm_no_new_version(self) -> None:
        """The network holds as many versions as before the last write."""
        ...

    def confirm_refused(self, reason: ComponentRefusal) -> None: ...

    def confirm_refused_as_needed(self, referrers: Sequence[tuple[str, str]]) -> None:
        """The last write was refused because each component of ``referrers``, a type and a
        name, needs a component it removes, and no other component is named."""
        ...

    def confirm_refused_as_unresolved(self, location: str, referred: str) -> None:
        """The last write was refused with a problem at ``location``, such as
        ``Generator.wind.bus``, whose message names ``referred``."""
        ...

    def confirm_refused_at(self, location: str, cause: AttributeRefusal) -> None:
        """The last write was refused for the one attribute at ``location``, such as
        ``Transformer.t.bus1``, and for ``cause``."""
        ...

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        """The last write landed, warned of each of ``warnings`` and of nothing else."""
        ...

    def confirm_refused_for_rules(self, problems: Sequence[RuleBroken]) -> None:
        """The last write was refused, by the check of a value or of the network as a whole,
        for exactly ``problems``, in any order."""
        ...

    def confirm_referrers(
        self, kind: ReferrerKind, references: Sequence[ComponentReference]
    ) -> None:
        """The referrers read are, of ``kind``, exactly ``references``, in any order."""
        ...

    def confirm_dependents(self, components: Sequence[tuple[str, str]]) -> None:
        """A removal of the component read, with what needs it, takes exactly ``components``
        with it, each a type and a name, in any order."""
        ...


class NetworkObjectDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    The network object is the one a notebook holds in memory. The driver reads it from the
    project at its first call and works on it until the scenario ends, without a save. It
    keeps the refusal and the answer of its last call, and the handle it took last."""

    def get_handle(self, project: str, network: str, component_type: str, name: str) -> None:
        """A refusal is kept, not raised."""
        ...

    def update_through_handle(self, edits: Sequence[HandleEdit]) -> None:
        """Chains ``edits`` on the handle got last, each on what the edit before answered. A
        refusal is kept, not raised."""
        ...

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        *,
        replace: bool = False,
    ) -> None:
        """By the type's name. With ``replace``, in place of the component of that name. A
        refusal is kept, not raised."""
        ...

    def remove(self, project: str, network: str, component_type: str, name: str) -> None:
        """By the type's name."""
        ...

    def find_by_class(self, project: str, network: str, component_type: str, name: str) -> None: ...

    def find_by_foreign_class(self, project: str, network: str) -> None:
        """Finds and lists by a class whose type no registered framework declares. Each
        refusal is kept, not raised."""
        ...

    def add_by_class(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        *,
        replace: bool = False,
    ) -> None:
        """A refusal is kept, not raised."""
        ...

    def remove_by_class(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None: ...

    def remove_by_name(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        """By the type's name, keeping the answer. A refusal is kept, not raised."""
        ...

    def add_by_class_with_values_beside(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        values: Mapping[str, object],
        *,
        replace: bool,
    ) -> None:
        """Gives ``values`` as keywords beside the object of the type's class. A refusal is
        kept, not raised."""
        ...

    def add_by_keyword(self, project: str, network: str, component_type: str, name: str) -> None:
        """Gives the type and the name as keywords. A refusal is kept, not raised."""
        ...

    def build_in_one_chain(
        self,
        project: str,
        network: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, Mapping[str, object]]],
    ) -> None:
        """Sets the snapshots, then adds each component by the type's name, each call on what
        the call before answered, keeping what the last call answered."""
        ...

    def assign_snapshots(self, project: str, network: str, snapshots: Sequence[str]) -> None:
        """Assigns the snapshots to the network object's attribute, as a notebook does."""
        ...

    def confirm_handle_reaches(self, component_type: str, name: str) -> None:
        """The handle's component is the one the network object holds."""
        ...

    def confirm_handle_answered(self) -> None:
        """Each edit of the last chain landed and answered the handle."""
        ...

    def confirm_handle_reads(self, attribute: str, value: object) -> None:
        """``value`` is a number, a text, a yes-or-no value, a list for a series, or None for
        no value."""
        ...

    def confirm_handle_reads_curve(self, attribute: str, curve: Curve | None) -> None: ...

    def confirm_handle_lacks(self, attribute: str) -> None:
        """The handle's component holds no attribute of that name at all."""
        ...

    def confirm_handle_answered_curve(self, curve: Curve | None) -> None:
        """The last read through the handle landed and answered ``curve``, or no curve."""
        ...

    def confirm_refused_at(self, attributes: Sequence[str], *, names_set_curve: bool) -> None:
        """The last call was refused for exactly ``attributes``. With ``names_set_curve``, the
        refusal tells the modeller to set a curve as a curve."""
        ...

    def confirm_refused_as_not_held(self, component_type: str, name: str) -> None: ...

    def confirm_refused_as_taken(self, component_type: str, name: str) -> None: ...

    def confirm_refused_as_undeclared_type(self) -> None:
        """Both the lookup and the listing were refused."""
        ...

    def confirm_refused_as_call_not_taken(self) -> None:
        """The last call was refused for the arguments it was given, before it changed the
        network object."""
        ...

    def confirm_component_names(self, component_type: str | None, names: Sequence[str]) -> None:
        """The network object holds exactly ``names`` of ``component_type``, or of every type
        with None."""
        ...

    def confirm_holds(self, component_type: str, name: str, attribute: str, value: object) -> None:
        """The network object's component holds ``value`` in ``attribute``."""
        ...

    def confirm_absent(self, component_type: str, name: str) -> None: ...

    def confirm_results_dropped(self, component_type: str, name: str, attribute: str) -> None:
        """The network object is not run, and its component holds no ``attribute`` output."""
        ...

    def confirm_found(self, component_type: str, name: str, attribute: str, value: object) -> None:
        """The last find by class found the component as an object of its class, holding ``value``
        in ``attribute``."""
        ...

    def confirm_found_by_class(
        self, component_type: str, name: str, attribute: str | None, value: object
    ) -> None:
        """A find by class now finds the component, holding ``value`` in ``attribute``
        unless ``attribute`` is None."""
        ...

    def confirm_answered_network_object(self) -> None: ...

    def confirm_removed(self, component_type: str, name: str) -> None:
        """The last removal answered the component the network object held before it."""
        ...

    def confirm_answered_nothing(self) -> None: ...

    def set_hourly_snapshots(self, project: str, network: str, first: str, count: int) -> None:
        """Sets the network object's snapshots from ``count`` hours from ``first``, as a
        notebook sets them from a range of dates, keeping the answer."""
        ...

    def confirm_landed(self) -> None:
        """The last call refused nothing."""
        ...

    def confirm_refused_because(self, refusals: Sequence[ValueRefusal]) -> None:
        """The last call refused exactly ``refusals``, as the error a notebook catches for
        them: a count alone, a value the framework's model refuses, or any other shape."""
        ...

    def confirm_holds_values(
        self, component_type: str, name: str, attribute: str, values: Sequence[float] | None
    ) -> None:
        """The network object's component holds ``values`` in ``attribute``, or with None
        nothing."""
        ...

    def confirm_snapshots(self, labels: Sequence[str]) -> None:
        """The network object's snapshots are ``labels``, as written."""
        ...


class ImportDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's PyPSA file or network until it imports it, then the
    network it imported into and what the import warned of."""

    def has_pypsa_file(
        self,
        snapshots: Sequence[str],
        weightings: Mapping[str, Weighting],
        generator: tuple[str, float] | None = None,
    ) -> None:
        """Writes the file with PyPSA, outside the system under test. A weighting left out
        is 1 at every snapshot. ``generator`` names the file's one generator and gives its
        nominal power."""
        ...

    def has_pypsa_file_with_curves(self, attribute: str, curves: Mapping[str, Curve]) -> None:
        """Writes the file with PyPSA, outside the system under test, with a generator for
        each of ``curves`` holding its curve on ``attribute`` in the order given."""
        ...

    def has_pypsa_network(
        self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
    ) -> None:
        """A `pypsa.Network` in memory, as a notebook builds one."""
        ...

    def import_file(self, project: str, network: str, framework: str, path: Path | None) -> None:
        """None imports the file ``has_pypsa_file`` wrote."""
        ...

    def import_network(self, project: str, network: str) -> None: ...

    def confirm_no_warning_about(self, topic: str) -> None: ...

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        """The import warned of each of ``warnings`` and of nothing else."""
        ...

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        """Compares the imported version with a later version of the same network that
        holds no snapshot weightings."""
        ...

    def has_file(self, framework: str, file_name: str) -> None:
        """Writes the file of that name, outside the system under test, for ``imports`` to
        import as a file of ``framework``."""
        ...

    def imports(self, project: str, network: str, *, refusal_expected: bool) -> None:
        """Imports the file ``has_file`` wrote and waits for the import to end. Unless
        ``refusal_expected``, a refused import raises AssertionError."""
        ...

    def confirm_imported(self) -> None:
        """The network holds as many components of each type, and the same snapshots, as
        PyPSA reads from the file."""
        ...

    def confirm_import_refused(self, refusal: ImportRefusal, texts: Sequence[str] = ()) -> None:
        """The refusal's message holds each of ``texts``."""
        ...

    def confirm_warnings(self, warnings: Sequence[FileWarning]) -> None:
        """The import warned of each of ``warnings`` and of nothing else."""
        ...

    def confirm_constraints(self, names: Sequence[str]) -> None:
        """The imported network holds exactly these constraints, in this order."""
        ...

    def confirm_constraint(self, name: str, expression: str, description: str) -> None: ...

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str | float
    ) -> None:
        """The component keeps ``value`` under ``column``, which the framework does not
        declare."""
        ...

    def confirm_transmission_techs(self, count: int) -> None:
        """``count`` of the Calliope network's techs have the base tech ``transmission``,
        and no TechNode names one of them."""
        ...

    def confirm_custom_maths(self, entries: Sequence[str]) -> None:
        """The Calliope network's Global holds custom maths of exactly these entries, each
        with content."""
        ...

    def confirm_undeclared_as_in_file(self, attribute: str) -> None:
        """Each tech the imported file gives a value of ``attribute`` keeps that value as
        undeclared, and no other component holds one. The driver reads the file itself,
        outside the system under test."""
        ...

    def confirm_held_by_no_component(self, attribute: str) -> None:
        """No component holds ``attribute``, declared or undeclared."""
        ...


class SeriesDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver keeps the last read, list or sheet, or its refusal, for the checks after it.
    A ``SeriesKey`` names its component type as the framework spells it, such as ``Load``."""

    def note_version(self, project: str, network: str) -> None:
        """Notes the network's current version, which ``noted`` later chooses."""
        ...

    def read(
        self,
        project: str,
        network: str,
        narrowing: SeriesNarrowing,
        version: VersionChoice | None,
        window: SnapshotWindow | None,
        *,
        of_outputs: bool = False,
    ) -> None:
        """None reads the current version over every snapshot. ``of_outputs`` reads the
        series a solve wrote instead of the network's own."""
        ...

    def read_one(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        version: VersionChoice | None,
        window: SnapshotWindow | None,
        *,
        of_outputs: bool = False,
    ) -> None: ...

    def list_series(
        self, project: str, network: str, narrowing: SeriesNarrowing, version: VersionChoice | None
    ) -> None: ...

    def download_sheet(
        self,
        project: str,
        network: str,
        component_type: str,
        attribute: str,
        components: Sequence[str],
        version: VersionChoice | None,
    ) -> None:
        """None downloads the current version."""
        ...

    def confirm_read(
        self, series: Mapping[SeriesKey, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        """The read holds exactly ``series``, over exactly ``snapshots``."""
        ...

    def confirm_read_holds_only(self, keys: Collection[SeriesKey]) -> None: ...

    def confirm_read_one(self, values: Sequence[float], snapshots: Sequence[str]) -> None: ...

    def confirm_listed(self, lengths: Mapping[SeriesKey, int]) -> None:
        """The list names exactly the series of ``lengths``, each with its length."""
        ...

    def confirm_listed_only(self, keys: Collection[SeriesKey]) -> None: ...

    def confirm_version(self, version: VersionChoice) -> None:
        """The last read or list is of ``version`` of the network it read."""
        ...

    def confirm_refused(self, refusal: SeriesRefusal) -> None: ...

    def confirm_sheet(
        self, columns: Mapping[str, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        """The sheet has a column for each component of ``columns``, in that order, holding
        its values, beside a column of exactly ``snapshots``."""
        ...

    def confirm_sheet_guards(self, texts: Sequence[str]) -> None:
        """Each of ``texts``, a component's name or a snapshot, is in the sheet guarded from
        running as a formula."""
        ...

    def sets(self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]) -> None:
        """Sets every series of ``series`` in one change. A refusal is kept for
        ``confirm_change_refused``, not raised."""
        ...

    def clears(self, project: str, network: str, key: SeriesKey, *, as_empty: bool) -> None:
        """Clears one series in a change of its own, given as an empty list when
        ``as_empty``. A refusal is kept for ``confirm_change_refused``, not raised."""
        ...

    def confirm_new_version(self) -> None:
        """The last change made one version, whose parent is the version held before it,
        and which is now the network's current version."""
        ...

    def confirm_no_new_version(self) -> None:
        """The last change made no version, and answered the version held before it."""
        ...

    def confirm_changed(
        self, changed: Collection[SeriesKey], unchanged: Collection[SeriesKey]
    ) -> None:
        """The last change named exactly ``changed`` as changed and ``unchanged`` as not."""
        ...

    def confirm_change_refused(self, key: SeriesKey, refusal: SeriesChangeRefusal) -> None:
        """The last change was refused for ``key`` alone, and the network is still at the
        version it held before the change."""
        ...


class RunDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's run: ``solve`` or ``submit`` names the network, and every
    later call reads that run."""

    def has_solver_reporting(self, outputs: Mapping[SeriesKey, Sequence[float]]) -> None:
        """The solver solves nothing for the next run, and reports ``outputs`` at each of
        the network's snapshots."""
        ...

    def has_solver_solving_until_cancelled(self) -> None:
        """The solver solves nothing for the next run, and ends it only when it is
        cancelled."""
        ...

    def solve(
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        """Waits until the run ends, whatever its outcome. A refusal is kept for
        ``confirm_solve_refused``, not raised."""
        ...

    def submit(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        *,
        method: str | None = None,
        idempotency_key: str | None = None,
    ) -> None:
        """Returns once the run is submitted, without waiting for it to end. None for
        ``method`` is the framework's default. A refusal is kept for
        ``confirm_submission_refused``, not raised."""
        ...

    def confirm_names_submitted_version(self) -> None:
        """The run names the network it was submitted for, at the version the network held
        just before the submission."""
        ...

    def confirm_method(self, method: str) -> None: ...

    def confirm_submission_refused(self, reason: SubmissionRefusal) -> None:
        """The last submission was refused for ``reason``."""
        ...

    def confirm_results_refused(self, reason: ResultsRefusal) -> None:
        """Reads the results without waiting until the run ends."""
        ...

    def confirm_failed(self, reason: str, detail: str | None = None) -> None:
        """Waits until the run ends. ``reason`` is a failure reason, as ``infeasible``.
        ``detail`` is the run's whole error, or None to leave it unchecked."""
        ...

    def confirm_times_in_order(self) -> None:
        """Waits until the run ends. The run was submitted, started and finished, in that
        order."""
        ...

    def confirm_measurements(self, objective: float) -> None:
        """Waits until the run ends. The run reports ``objective`` and a solve time."""
        ...

    def confirm_no_measurements(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_no_failure(self) -> None:
        """Waits until the run ends. The run reports no failure reason and no error."""
        ...

    def confirm_second_is_first(self) -> None:
        """The second submission of the scenario answered the first submission's run. Does
        not wait until the run ends."""
        ...

    def confirm_second_is_new(self) -> None:
        """The second submission of the scenario answered a run of its own."""
        ...

    def confirm_solve_params(self, params: Mapping[str, JsonValue]) -> None:
        """Waits until the run ends."""
        ...

    def confirm_solve_params_refused(self, params: Sequence[str]) -> None:
        """The last submission was refused for the solve params at ``params``, in that
        order. A param inside another is written as its dotted path."""
        ...

    def confirm_output_reported(self, component_type: str, component: str, attribute: str) -> None:
        """Waits until the run ends."""
        ...

    def confirm_no_output(self, component_type: str, attribute: str) -> None:
        """Waits until the run ends. No component of ``component_type`` reports
        ``attribute``."""
        ...

    def confirm_second_solved_version_first_saved(self) -> None:
        """Waits until both runs of the scenario end."""
        ...

    def confirm_each_run_saved_own_results(self) -> None:
        """Waits until every run of the scenario ends. Each run saved a version of its own,
        which holds results and names that run as its author."""
        ...

    def solve_with_unsaved_component(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        component: tuple[str, str, Mapping[str, object]],
    ) -> None:
        """Adds ``component``, its type, name and attributes, to a network object the
        driver does not save, and solves that object, as ``submit`` does. The solve saves
        the change only once the network passes validation. A refusal is kept for
        ``confirm_solve_refused``, not raised."""
        ...

    def cancel(self) -> None:
        """A refusal is kept for ``confirm_cancel_refused`` and
        ``confirm_every_cancel_accepted``, not raised."""
        ...

    def confirm_cancel_refused(self, reason: CancelRefusal) -> None: ...

    def confirm_every_cancel_accepted(self) -> None:
        """The scenario cancelled the run at least once, and no cancel was refused."""
        ...

    def confirm_results_readable(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_every_run_succeeded(self) -> None:
        """Waits until every run of the scenario ends."""
        ...

    def confirm_log_lines(self, source: str, text: str, count: int | None) -> None:
        """Waits until the run ends. ``count`` lines of the run's log from ``source``, as
        ``solver`` or ``conductor``, hold ``text``. None for ``count`` is at least one."""
        ...

    def confirm_warnings(self, warnings: Sequence[tuple[str, str]]) -> None:
        """Waits until the run ends. The run warns of exactly ``warnings``, each its type,
        as ``pf-not-converged``, and its whole detail."""
        ...

    def confirm_method_available(self, project: str, network: str, method: str) -> None:
        """``method`` can run on the network's latest version."""
        ...

    def confirm_method_unavailable(
        self, project: str, network: str, method: str, precondition: str
    ) -> None:
        """``method`` cannot run on the network's latest version, which does not meet
        ``precondition``, as ``has_results``."""
        ...

    def cancel_first(self) -> None:
        """Cancels the first run the scenario submitted."""
        ...

    def wait_until_solving(self) -> None: ...

    def confirm_succeeded(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_cancelled(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_first_cancelled(self) -> None:
        """Waits until the first run the scenario submitted ends."""
        ...

    def confirm_found_only_the_saved_version(self, finding: VersionFinding) -> None:
        """The network's versions narrowed by ``finding`` are only the one the run saved."""
        ...

    def confirm_unsolved_versions_name_no_run(self) -> None:
        """The network's unsolved versions are every version but the one the run saved,
        and none names a run."""
        ...

    def confirm_no_failed_solved_version(self) -> None: ...

    def confirm_no_solved_version(self) -> None: ...

    def confirm_listed_as_updated_by_run(self) -> None:
        """Every project's listing gives the network the time the run saved its version as
        the time it was last updated."""
        ...

    def confirm_runs_listed(self, project: str, network: str | None, runs: Sequence[int]) -> None:
        """The runs listed for the network, or for the project when ``network`` is None, are
        the scenario's runs at these positions in the order submitted, counting from 0."""
        ...

    def confirm_objective_matches_reference(self, objective: float) -> None: ...

    def confirm_constraint_binding(self, name: str) -> None: ...

    def confirm_constraint_not_binding(self, name: str) -> None: ...

    def confirm_constraint_dual(self, name: str) -> None:
        """The constraint has one row, and its dual is a finite number."""
        ...

    def confirm_constraint_value(self, name: str, value: float, slack: float) -> None: ...

    def confirm_constraint_slack_below(self, name: str, bound: float) -> None:
        """The value is above 0, and the slack is ``bound`` less the value."""
        ...

    def confirm_constraint_value_in_each_snapshot(
        self, name: str, value: float, slack: float, snapshots: int
    ) -> None: ...

    def confirm_constraint_binding_in(self, name: str, binding: int, snapshots: int) -> None:
        """The constraint has a row per snapshot, binds in ``binding`` of them, and has a
        finite dual in each."""
        ...

    def confirm_constraint_without_cells(self, name: str) -> None: ...

    def confirm_constraints(self, constraints: Sequence[ConstraintNumbers]) -> None:
        """Waits until the run ends. The run reports exactly ``constraints``, in order."""
        ...

    def confirm_global_constraints(self, constraints: Sequence[GlobalConstraintNumbers]) -> None:
        """Waits until the run ends. The run reports exactly ``constraints``, in order."""
        ...

    def confirm_constraint_cells(
        self, name: str, dimensions: tuple[CellDimension, ...], rows: Mapping[str, ConstraintRow]
    ) -> None:
        """Waits until the run ends. Each of the constraint's ``value``, ``slack``, ``dual``
        and ``binding`` is by cell over ``dimensions``, and holds only the row ``rows``
        gives it."""
        ...

    def confirm_saved_version_invalid(self) -> None:
        """Waits until the run ends. The version the run saved is invalid and holds no
        metadata."""
        ...

    def confirm_network_output(self, attribute: str) -> None:
        """Waits until the run ends. The version the run saved holds ``attribute`` as a
        finite number, an output of the whole network rather than of a component."""
        ...

    def confirm_no_component_added(self) -> None:
        """Waits until the run ends. The version the run saved holds as many components of
        each type as the version it read."""
        ...

    def confirm_outputs_differ(
        self, component_type: str, name: str, first: str, second: str
    ) -> None:
        """Waits until the run ends. The run reports both outputs of the component, with
        different values."""
        ...

    def confirm_output_nodes(self, component_type: str, name: str, nodes: frozenset[str]) -> None:
        """Waits until the run ends. The ``nodes=`` labels of the component's outputs are
        exactly ``nodes``."""
        ...

    def confirm_output_exceeds(
        self, component_type: str, name: str, attribute: str, floor: float
    ) -> None:
        """Waits until the run ends. The output holds a value above ``floor`` in at least
        one snapshot."""
        ...

    def confirm_prices_match_reference(self, prices: Mapping[str, Sequence[float]]) -> None:
        """``prices`` holds each bus's marginal price at each snapshot."""
        ...

    def confirm_output(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        """The run's results hold the output attribute's value at each snapshot."""
        ...

    def confirm_measure(
        self, measure: str, component_type: str, component: str, values: Sequence[float]
    ) -> None:
        """``values`` holds the measure's value at each snapshot."""
        ...

    def confirm_measure_sums_to_total(
        self, measure: str, component_type: str, component: str
    ) -> None: ...

    def confirm_measure_groups(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], float],
    ) -> None:
        """The measure of the components ``filters`` keeps, summed by ``group_by``, has
        exactly the groups of ``groups``, each with its total over the run. A key of
        ``filters`` or ``group_by`` is ``component_type``, ``bus`` or ``carrier``."""
        ...

    def confirm_measure_groups_over_time(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], Sequence[float]],
    ) -> None:
        """As ``confirm_measure_groups``, with each group's value at each snapshot."""
        ...

    def confirm_measure_not_over_time(self, measure: str) -> None:
        """Asked for its values at each snapshot, every group of the measure holds its
        total and none."""
        ...

    def confirm_results_name_run(self) -> None:
        """Waits until the run ends. The network's current version names the run as the
        source of its results."""
        ...

    def confirm_derived_value_matches(self, expression: str, values: Sequence[float]) -> None:
        """The derived value of ``expression``, worked out from the run, has one row:
        ``values`` holds its value at each snapshot, or its one value where it does not vary
        over time."""
        ...

    def confirm_derived_value_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        """The derived value of ``expression`` is one value, the measure's total."""
        ...

    def confirm_derived_value_total_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        """The derived value of ``expression`` has one row, whose total is the measure's."""
        ...

    def confirm_derived_value_refused(self, expression: str, reason: str) -> None:
        """The derived value of ``expression`` has a problem whose message holds ``reason``."""
        ...

    def calculate_derived_values(self, drafts: Sequence[DerivedValueEntry] | None = None) -> None:
        """Works out from the run's results the network's current derived values, or
        ``drafts`` without saving them. The ``confirm_calculated_`` checks read the answer."""
        ...

    def calculate_results_derived_values(self, project: str, network: str) -> None:
        """Works out the derived values of the version that holds the network's results.
        Keeps the refusal of a network that holds none."""
        ...

    def confirm_calculated_cells(self, name: str, cells: DerivedValueCells) -> None: ...

    def confirm_calculated_total(self, name: str, total: float) -> None:
        """``name`` works out to one row, whose total is ``total``. A NaN matches a NaN."""
        ...

    def confirm_calculated_unit(self, name: str, unit: str) -> None: ...

    def confirm_calculated_is_output(
        self, name: str, component: str, output: tuple[str, str, str]
    ) -> None:
        """The row of ``component`` totals the value the solve reported for ``output``, a
        component type, a component and an attribute that holds one value."""
        ...

    def confirm_calculated_is_objective(self, name: str) -> None:
        """The one row totals the run's objective."""
        ...

    def confirm_measure_group_names(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: str,
        groups: Sequence[str],
        *,
        over_time: bool,
    ) -> None:
        """The query has one group for each of ``groups``, in any order, and no other."""
        ...

    def confirm_calculated_problem(self, name: str, problem: ExpressionProblem) -> None:
        """``name`` works out to no value, and ``problem`` is its problem."""
        ...

    def confirm_calculated_names(self, names: Sequence[str]) -> None:
        """The answer holds exactly ``names``, in this order."""
        ...

    def confirm_calculated_snapshots(self, snapshots: Sequence[str]) -> None: ...

    def confirm_calculated_at_current_version(self) -> None:
        """The answer was worked out from the network's current version."""
        ...

    def confirm_calculation_refused_as_unsolved(self) -> None: ...

    def confirm_share(
        self,
        supply: Sequence[SeriesKey],
        demand: Sequence[SeriesKey],
        weights: Sequence[float],
        share: float,
    ) -> None:
        """``supply`` and ``demand`` name the run's outputs each side adds up at each
        snapshot, and each snapshot counts ``weights`` times."""
        ...

    def confirm_not_share(
        self,
        supply: Sequence[SeriesKey],
        demand: Sequence[SeriesKey],
        weights: Sequence[float],
        share: float,
    ) -> None: ...

    def confirm_idle_snapshots(self, generator: str, count: int) -> None:
        """The generator's output is 0 in exactly ``count`` snapshots."""
        ...

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        """What the link takes in at each snapshot leaves it ``snapshots`` snapshots later,
        wrapping from the last snapshot to the first."""
        ...

    def confirm_no_new_version(self) -> None:
        """The network holds as many versions as before the last submission."""
        ...

    def confirm_solve_refused(self, location: str, label: str) -> None:
        """The solve was refused with a problem at ``location``, such as ``objective[1]``,
        whose message names ``label``."""
        ...


WorkflowName = Literal["one-solve", "raise-gas", "price-check", "cap-gas", "uncap"]
"""The workflows a modeller writes in a notebook, each built from the published steps.
``one-solve`` loads a network, solves it and saves the solved network. ``raise-gas`` loads
it, checks it has the generator ``gas``, and solves in the loop ``raise-loop``, adding
``step_mw`` to the gas after each infeasible solve, up to ``max_passes`` passes, then saves
the feasible network. ``price-check`` sets the gas price to ``gas_price``, sets it back to
50 when the price is above 50, and solves. ``cap-gas`` adds the constraint ``gas-cap`` of
``expression`` in the step ``add-cap``, scales its bound by ``cut`` in the step ``halve``,
solves and saves. ``uncap`` removes the constraint ``constraint`` in the step ``uncap``,
solves and saves."""


@dataclass(frozen=True)
class PassSolve:
    """The solve of one pass of ``raise-loop``: its step status, and the gas and network
    status of the network in its result."""

    pass_number: int
    gas_mw: float
    status: str


class WorkflowDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's workflow run: ``run_to_end`` starts it, and every later call
    reads that run."""

    def run_to_end(
        self,
        project: str,
        network: str,
        workflow: WorkflowName,
        values: Mapping[str, float | str],
    ) -> None:
        """Runs ``workflow`` on the current version of the network, with ``values`` for its
        variables, and waits until the run ends."""
        ...

    def confirm_status(self, status: str) -> None: ...

    def confirm_step_keys(self, step_keys: Sequence[str]) -> None:
        """The run recorded these steps, and no other, in this order."""
        ...

    def confirm_every_step_status(self, status: str) -> None: ...

    def confirm_step_status(self, step_key: str, status: str) -> None: ...

    def confirm_step_not_run(self, step_key: str) -> None: ...

    def confirm_step_failed(self, step_key: str, error_type: str, word: str | None) -> None:
        """``word``, when given, is in the step's error message."""
        ...

    def confirm_objective(self, step_key: str, objective: float) -> None:
        """The objective of the result of the solve ``step_key``."""
        ...

    def confirm_pass_solves(self, solves: Sequence[PassSolve]) -> None:
        """The run's solves are these, in this order, one for each pass."""
        ...

    def confirm_last_pass(self, solve: PassSolve) -> None: ...

    def confirm_infeasible_reasons(self, pass_numbers: Sequence[int], word: str) -> None:
        """The solve of each pass is infeasible, with a reason that names ``word``."""
        ...

    def confirm_infeasible_results(self, pass_numbers: Sequence[int]) -> None:
        """The result of the solve of each pass is not feasible, holds the reason its step
        shows, and has no objective."""
        ...

    def confirm_result_networks(self, solves: Sequence[PassSolve]) -> None:
        """The network in the result of the solve of each pass has that pass's gas and
        status."""
        ...

    def confirm_solver_logs(self, pass_numbers: Sequence[int], word: str) -> None:
        """The log of the solve run of each pass holds a line from the solver that names
        ``word``."""
        ...

    def confirm_ended_before(self, pass_numbers: Sequence[int], step_key: str) -> None:
        """The solve of each pass ended before the step ``step_key`` started."""
        ...

    def confirm_current_solved(
        self, project: str, network: str, status: str, objective: float
    ) -> None: ...

    def confirm_current_value(
        self, project: str, network: str, component: tuple[str, str], attribute: str, value: float
    ) -> None:
        """``component`` is a component type and a name."""
        ...

    def confirm_written_by(self, project: str, network: str, step_key: str) -> None:
        """The run's step ``step_key`` wrote the network's current version, after the version
        the run started from."""
        ...

    def confirm_only_starting_version(self, project: str, network: str) -> None:
        """The network holds the version the run started from, and no other."""
        ...

    def confirm_gas_energy(self, step_key: str, energy_mwh: float) -> None:
        """The generator ``gas`` gives ``energy_mwh`` over the day in the result of the solve
        ``step_key``."""
        ...

    def confirm_current_gas_energy(self, project: str, network: str, energy_mwh: float) -> None:
        """The generator ``gas`` gives ``energy_mwh`` over the day in the network's current
        version."""
        ...

    def confirm_solve_matches_current(self, project: str, network: str, step_key: str) -> None:
        """The result of the solve ``step_key`` has the objective, the capacity built of the
        generator ``wind`` and the hourly dispatch of the generator ``gas`` of the network's
        current version."""
        ...


FieldKind = Literal["input", "variable", "result"]
"""How an expression reads a field: as a value the network holds, as a variable of the
solve, or as a value only a solve gives."""

MeasureGroup = Literal["measures", "built-ins"]


@dataclass(frozen=True)
class NamedReference:
    """What a field's value names: a component of one of ``component_types``, a component of
    the type the field ``type_from_field`` holds, or, for an ``attribute`` reference, an
    attribute of ``component_type``. ``also_catalogue`` lets the value name a standard type
    in place of a component."""

    kind: Literal["component", "attribute"]
    component_types: tuple[str, ...] = ()
    type_from_field: str | None = None
    component_type: str | None = None
    strength: Literal["required", "advisory"] | None = None
    also_catalogue: bool = False


@dataclass(frozen=True)
class CurveSupport:
    """``x`` is the quantity a curve's breakpoints measure, and ``scaled_by`` the capacity
    that scales it, if any. ``one_sign`` keeps every value on one side of zero."""

    x: str
    scaled_by: str | None
    one_sign: bool


@dataclass(frozen=True)
class MethodFacts:
    label: str
    preconditions: tuple[str, ...]
    writes: str
    has_objective: bool


QuantityKind = Literal["variable", "input"]


@dataclass(frozen=True)
class VocabularyQuantity:
    """A quantity a custom constraint may name, as ``Type.attribute``, with the keys that
    filter its components."""

    name: str
    kind: QuantityKind
    filter_keys: tuple[str, ...]


class FrameworkDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A framework is named as the modeller names it, whatever the case, and a component type
    by its name, not its url token. Every description is read with its descriptions."""

    def confirm_installed(self, framework: str, version: str) -> None:
        """The installed frameworks include ``framework`` at ``version``."""
        ...

    def confirm_read_as(self, spelling: str, framework: str, version: str) -> None:
        """The framework read as ``spelling`` names itself ``framework``, at ``version``."""
        ...

    def confirm_not_installed(self, framework: str) -> None: ...

    def confirm_component_type_count(self, framework: str, count: int) -> None: ...

    def confirm_component_type_not_declared(self, framework: str, component_type: str) -> None: ...

    def confirm_no_unit_in_descriptions(self, framework: str, component_type: str) -> None:
        """At least one field has a unit, and no field's description repeats it."""
        ...

    def confirm_field_settings(
        self,
        framework: str,
        component_type: str,
        field: str,
        unit: str | None,
        default: JsonValue,
        required: bool | None,
    ) -> None: ...

    def confirm_ranked(
        self, framework: str, component_type: str, outputs: bool, fields: Sequence[str]
    ) -> None:
        """The inputs, or the outputs, that carry a default rank are ``fields``, ranked 1, 2
        and on in this order."""
        ...

    def confirm_no_default_rank(self, framework: str, component_type: str, field: str) -> None: ...

    def confirm_curve(
        self, framework: str, component_type: str, field: str, curve: CurveSupport | None
    ) -> None:
        """None means the field takes no curve."""
        ...

    def confirm_field_kind(
        self, framework: str, component_type: str, field: str, kind: FieldKind
    ) -> None: ...

    def confirm_field_reference(
        self, framework: str, component_type: str, field: str, reference: NamedReference | None
    ) -> None:
        """None means the field names nothing."""
        ...

    def confirm_port_family(
        self, framework: str, component_type: str, family: str, base: str, is_input: bool
    ) -> None: ...

    def confirm_no_port_families(self, framework: str, component_type: str) -> None: ...

    def confirm_family_pattern(
        self, framework: str, component_type: str, family: str, member: str, non_member: str
    ) -> None:
        """The family's pattern matches the whole of ``member`` and does not match
        ``non_member``."""
        ...

    def confirm_family_members(
        self, framework: str, component_type: str, family: str, members: str
    ) -> None: ...

    def confirm_family_reference(
        self, framework: str, component_type: str, family: str, reference: NamedReference | None
    ) -> None: ...

    def confirm_referrers(
        self, framework: str, component_type: str, referrers: Sequence[str], *, exactly: bool
    ) -> None:
        """Each referrer is ``<type>.<field>``, a single field. With ``exactly``, the type's
        single-field referrers are these and no other, in this order."""
        ...

    def confirm_not_referrer(self, framework: str, component_type: str, referrer: str) -> None: ...

    def confirm_family_referrers(
        self, framework: str, component_type: str, family: str, referrers: Sequence[str]
    ) -> None:
        """The port family ``family`` of each of ``referrers`` names the type, in this order,
        each listed with the family's own pattern."""
        ...

    def confirm_referrer_order(self, framework: str, component_type: str) -> None:
        """The referrers are in their types' url token order, then in the order each type
        declares its fields and then its port families."""
        ...

    def confirm_shipped_standard_types(self, framework: str, component_type: str) -> None:
        """The standard types listed are the ones the framework's shipped catalogue holds
        for ``component_type``, in name order."""
        ...

    def confirm_standard_type(
        self,
        framework: str,
        component_type: str,
        name: str,
        values: Mapping[str, JsonValue],
    ) -> None:
        """The standard type holds ``values``, among others."""
        ...

    def confirm_no_standard_types(self, framework: str, component_type: str) -> None: ...

    def confirm_measures(
        self, framework: str, group: MeasureGroup, expected: Sequence[Mapping[str, JsonValue]]
    ) -> None:
        """The framework publishes these measures, or built-ins, in this order. Each row
        holds the facts it names, among ``name``, ``unit``, ``dimensions``, ``arguments``,
        ``description`` and ``component_types``; a ``component_types`` of None means rows of
        every type."""
        ...

    def confirm_method_order(self, framework: str, methods: Sequence[str]) -> None: ...

    def confirm_method(self, framework: str, method: str, facts: MethodFacts) -> None: ...

    def confirm_method_options(self, framework: str, method: str, options: Sequence[str]) -> None:
        """The method takes these options and no other, in this order."""
        ...

    def confirm_method_description(self, framework: str, method: str, description: str) -> None: ...

    def confirm_takes_constraints(self, framework: str) -> None:
        """A network of the framework may hold custom constraints."""
        ...

    def confirm_vocabulary_includes(
        self, framework: str, quantities: Sequence[VocabularyQuantity]
    ) -> None:
        """The constraint vocabulary holds each of ``quantities``, among others."""
        ...

    def confirm_vocabulary_lists(
        self, framework: str, quantities: Sequence[VocabularyQuantity]
    ) -> None:
        """The constraint vocabulary holds exactly ``quantities``, in this order."""
        ...

    def confirm_vocabulary_names_none(self, framework: str, names: Sequence[str]) -> None: ...

    def confirm_vocabulary_order(self, framework: str, component_types: Sequence[str]) -> None:
        """The vocabulary names the quantities of exactly ``component_types``, one type after
        another in this order, and each type's variables before its inputs."""
        ...

    def confirm_vocabulary_filter_keys(self, framework: str, keys: Sequence[str]) -> None:
        """Every key any quantity takes, in the order first taken."""
        ...

    def confirm_measure_keys(self, framework: str, keys: Sequence[str]) -> None:
        """The keys a run's measures may be grouped and filtered by, in this order."""
        ...

    def confirm_vocabulary_not_installed(self, framework: str) -> None: ...


class CapabilityDriver(Protocol):
    """What the server says it can do. Only the server answers this, so a driver for the
    library raises."""

    def confirm_keeps_history(self) -> None: ...

    def confirm_keeps_no_history(self, detail: str) -> None: ...

    def confirm_keeps_run_measures(self) -> None: ...

    def confirm_reads_network_files(self) -> None: ...

    def confirm_file_format_listed(
        self, file_format: str, title: str, framework: str, file_extension: str
    ) -> None: ...

    def confirm_file_format_abilities(
        self, file_format: str, *, can_import: bool, can_export: bool
    ) -> None: ...
