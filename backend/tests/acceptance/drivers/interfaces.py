from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Literal, Protocol

if TYPE_CHECKING:
    from pathlib import Path

    from pydantic import JsonValue

    from tests.acceptance.dsl.templates import NetworkTemplate

Weighting = float | Sequence[float]
"""One value for every snapshot, or one value for each snapshot."""

SeriesKey = tuple[str, str, str]
"""A component type, a component name and an attribute."""

RenameRefusal = Literal["taken"]
"""Why a rename is refused: the component's type already holds the new name."""


class ProjectDriver(Protocol):
    def has_project(self, project: str) -> None: ...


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

    def slice(self, keep: Sequence[int]) -> None:
        """``keep`` holds the 1-based positions of the snapshots kept."""
        ...

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None: ...

    def compare_last_two_versions(self) -> None: ...

    def restore_previous_version(self) -> None: ...

    def copy(self, to_name: str) -> None: ...

    def save(self) -> None: ...

    def count_snapshots(self) -> int: ...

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

    def confirm_not_refused(self) -> None: ...


class ComponentDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver keeps the refusal of its last rename, and the versions the network held
    before it, for the checks that follow."""

    def has_component(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None: ...

    def rename(
        self, project: str, network: str, component_type: str, name: str, new_name: str
    ) -> None:
        """A refusal is kept for ``confirm_refused``, not raised."""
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
        value: str,
    ) -> None:
        """The component's ``attribute``, such as ``bus2`` or ``carrier``, names ``value``."""
        ...

    def confirm_no_new_version(self) -> None:
        """The network holds as many versions as before the last rename."""
        ...

    def confirm_refused(self, reason: RenameRefusal) -> None: ...


class ImportDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's PyPSA file or network until it imports it, then the
    network it imported into and what the import warned of."""

    def has_pypsa_file(self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]) -> None:
        """Writes the file with PyPSA, outside the system under test. A weighting left out
        is 1 at every snapshot."""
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

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        """Compares the imported version with a later version of the same network that
        holds no snapshot weightings."""
        ...


class RunDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's run: ``solve`` or ``submit`` names the network, and every
    later call reads that run."""

    def has_solver_reporting(
        self, snapshots: Sequence[str], outputs: Mapping[SeriesKey, Sequence[float]]
    ) -> None:
        """The solver solves nothing for the next run, and reports ``outputs`` at each of
        ``snapshots``."""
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
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        """Returns once the run is submitted, without waiting for it to end."""
        ...

    def cancel(self) -> None: ...

    def confirm_succeeded(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_cancelled(self) -> None:
        """Waits until the run ends."""
        ...

    def confirm_objective_matches_reference(self, objective: float) -> None: ...

    def confirm_constraint_binding(self, name: str) -> None: ...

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

    def confirm_solve_refused(self, location: str, label: str) -> None:
        """The solve was refused as an invalid snapshot weighting, with a problem at
        ``location``, such as ``objective[1]``, whose message names the snapshot's
        ``label``."""
        ...
