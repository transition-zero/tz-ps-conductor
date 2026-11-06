from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.dsl.templates import NetworkTemplate

Weighting = float | Sequence[float]
"""One value for every snapshot, or one value for each snapshot."""

SeriesKey = tuple[str, str, str]
"""A component type, a component name and an attribute."""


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


class ImportDriver(Protocol):
    """Every check raises AssertionError naming what it expected and what it found.

    A driver holds one scenario's PyPSA file or network until it imports it, then the
    network it imported into and what the import warned of."""

    def has_project(self, project: str) -> None: ...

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

    def import_legacy_file(self, project: str, network: str, path: Path) -> None:
        """A PyPSA file whose one `snapshots_weightings` variable is the form PyPSA wrote
        before it split it into three."""
        ...

    def import_network(self, project: str, network: str) -> None: ...

    def confirm_no_warning_about(self, topic: str) -> None: ...

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        """Compares the imported version with a later version of the same network that
        holds no snapshot weightings."""
        ...


class RunDriver(Protocol):
    pass
