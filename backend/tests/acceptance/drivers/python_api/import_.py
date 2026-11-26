from __future__ import annotations

import logging
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import TYPE_CHECKING

from tz_ps_models import NetworkFileWarning
from tz_ps_ports import LoadFailureReason, NetworkLoadError

from tests.acceptance.drivers import calliope_networks
from tests.acceptance.drivers.calliope_networks import FoundComponent
from tests.acceptance.drivers.network_files import (
    FoundFileWarning,
    confirm_constraints,
    confirm_contents,
    confirm_warnings,
    write_file,
)
from tests.acceptance.drivers.pypsa_import import (
    FILE_NAME,
    FRAMEWORK,
    LOCATIONS_BY_TOPIC,
    WEIGHTING_OTHER_THAN_ONE,
)
from tests.acceptance.drivers.python_api.project import get_project
from tests.acceptance.drivers.write_warnings import FoundWarning, confirm_warned
from tests.acceptance.support.pypsa_files import (
    build_pypsa_network,
    write_pypsa_file,
    write_pypsa_file_with_curves,
)
from tz_ps_conductor import Network, Project
from tz_ps_conductor.logging_config import add_log_handler

if TYPE_CHECKING:
    from pathlib import Path

    import pypsa

    from tests.acceptance.drivers.interfaces import (
        Curve,
        FileWarning,
        ImportRefusal,
        Weighting,
        WriteWarning,
    )

_TITLE = "acceptance"


class _WarningRecords(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.WARNING)
        self.warnings: list[NetworkFileWarning] = []

    def emit(self, record: logging.LogRecord) -> None:
        found = NetworkFileWarning.find_in_log_record(record)
        if found is not None:
            self.warnings.append(found)


class PythonImportDriver:
    """A notebook sees an import's warnings as the log records the readers write, so the
    driver reads them from the log."""

    def __init__(self, files: Path) -> None:
        self._files = files
        self._project: Project | None = None
        self._name = ""
        self._file: Path | None = None
        self._file_framework = FRAMEWORK
        self._pypsa_network: pypsa.Network | None = None
        self._warnings: list[NetworkFileWarning] = []
        self._refusal: Exception | None = None

    def has_pypsa_file(
        self,
        snapshots: Sequence[str],
        weightings: Mapping[str, Weighting],
        generator: tuple[str, float] | None = None,
    ) -> None:
        self._file = write_pypsa_file(self._files / FILE_NAME, snapshots, weightings, generator)

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        confirm_warned(
            warnings,
            [FoundWarning(None, warning.location, warning.message) for warning in self._warnings],
        )

    def has_pypsa_file_with_curves(self, attribute: str, curves: Mapping[str, Curve]) -> None:
        self._file = write_pypsa_file_with_curves(self._files / FILE_NAME, attribute, curves)

    def has_pypsa_network(
        self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
    ) -> None:
        self._pypsa_network = build_pypsa_network(snapshots, weightings)

    def import_file(self, project: str, network: str, framework: str, path: Path | None) -> None:
        chosen = path if path is not None else self._file
        if chosen is None:
            raise AssertionError("expected a PyPSA file from the scenario's set-up, found none")
        with self._record_warnings():
            imported = Network.load_network_file(framework, chosen, name=network)
        self._save(project, imported)

    def import_network(self, project: str, network: str) -> None:
        if self._pypsa_network is None:
            raise AssertionError("expected a PyPSA network from the scenario's set-up, found none")
        with self._record_warnings():
            imported = Network.import_network(FRAMEWORK, self._pypsa_network, name=network)
        self._save(project, imported)

    def confirm_no_warning_about(self, topic: str) -> None:
        prefixes = LOCATIONS_BY_TOPIC[topic]
        about = [warning for warning in self._warnings if warning.location.startswith(prefixes)]
        if about:
            raise AssertionError(f"expected no warning about {topic}, found {about}")

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        project = self._get_project()
        held = project.get_network(self._name).snapshot_weightings
        other = {name: [WEIGHTING_OTHER_THAN_ONE] * len(values) for name, values in held.items()}
        project.update_snapshot_weightings(self._name, other, title=_TITLE)
        project.update_snapshot_weightings(self._name, {}, title=_TITLE)
        versions = project.list_versions(self._name)
        compared = project.compare_versions(
            self._name, versions[0].version_id, versions[-1].version_id
        ).snapshot_weightings.weightings
        if not compared:
            raise AssertionError("expected the comparison to list the snapshot weightings")
        changed = [entry for entry in compared if entry.changed]
        if changed:
            raise AssertionError(f"expected no snapshot weighting changed, found {changed}")

    def has_file(self, framework: str, file_name: str) -> None:
        self._file = write_file(self._files, framework, file_name)
        self._file_framework = framework

    def imports(self, project: str, network: str, *, refusal_expected: bool) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        self._project, self._name, self._refusal = get_project(project), network, None
        try:
            with self._record_warnings():
                imported = Network.load_network_file(self._file_framework, self._file, name=network)
                self._project.save_network(imported, title=_TITLE)
        except Exception as refusal:
            if not refusal_expected:
                raise
            self._refusal = refusal

    def confirm_imported(self) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        network = self._get_project().get_network(self._name)
        counts = Counter(component.component_type for component in network.components)
        confirm_contents(self._file, counts, list(network.timesteps))

    def confirm_import_refused(self, refusal: ImportRefusal, texts: Sequence[str] = ()) -> None:
        found = self._refusal
        if refusal == "snapshots not one list":
            refused = isinstance(found, ValueError | TypeError) and (
                "flat sequence of timesteps" in str(found)
            )
        else:
            refused = (
                isinstance(found, NetworkLoadError)
                and found.reason is LoadFailureReason.UNREADABLE_CONTENT
            )
        detail = (found.detail or "") if isinstance(found, NetworkLoadError) else ""
        if not refused or not all(text in detail for text in texts):
            raise AssertionError(
                f"expected the import refused as {refusal!r}, naming {list(texts)}, found {found!r}"
            )

    def confirm_warnings(self, warnings: Sequence[FileWarning]) -> None:
        confirm_warnings(
            warnings,
            [
                FoundFileWarning(warning.location, warning.message, warning.value_left_out)
                for warning in self._warnings
            ],
        )

    def confirm_constraints(self, names: Sequence[str]) -> None:
        held = self._get_project().get_network(self._name).constraints
        confirm_constraints(names, [constraint.name for constraint in held])

    def confirm_constraint(self, name: str, expression: str, description: str) -> None:
        held = {
            constraint.name: constraint
            for constraint in self._get_project().get_network(self._name).constraints
        }
        found = held.get(name)
        if found is None or (found.expression, found.description) != (expression, description):
            raise AssertionError(
                f"expected constraint {name!r} to read {expression!r} described as "
                f"{description!r}, found {found}"
            )

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str | float
    ) -> None:
        component = self._get_project().get_network(self._name).find_component(component_type, name)
        found = None if component is None else component.unmapped.get(column)
        if found != value:
            raise AssertionError(
                f"expected {component_type} {name!r} to keep {value!r} under {column!r}, "
                f"found {component}"
            )

    def confirm_transmission_techs(self, count: int) -> None:
        calliope_networks.confirm_transmission_techs(count, self._list_found_components())

    def confirm_custom_maths(self, entries: Sequence[str]) -> None:
        calliope_networks.confirm_custom_maths(entries, self._list_found_components())

    def confirm_undeclared_as_in_file(self, attribute: str) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        calliope_networks.confirm_undeclared_as_in_file(
            self._file, attribute, self._list_found_components()
        )

    def confirm_held_by_no_component(self, attribute: str) -> None:
        calliope_networks.confirm_held_by_no_component(attribute, self._list_found_components())

    def _list_found_components(self) -> list[FoundComponent]:
        return [
            FoundComponent(
                component.component_type, component.name, component.metadata, component.unmapped
            )
            for component in self._get_project().get_network(self._name).components
        ]

    @contextmanager
    def _record_warnings(self) -> Iterator[None]:
        records = _WarningRecords()
        with add_log_handler(records):
            yield
        self._warnings = records.warnings

    def _save(self, project: str, imported: Network) -> None:
        self._project = Project.get(project)
        self._name = imported.name
        self._project.save_network(imported, title=_TITLE)

    def _get_project(self) -> Project:
        if self._project is None:
            raise AssertionError("expected a project from the scenario's set-up, found none")
        return self._project
