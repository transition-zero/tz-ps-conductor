from __future__ import annotations

import logging
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import TYPE_CHECKING

from tz_ps_models import NetworkFileWarning

from tests.acceptance.drivers.pypsa_import import (
    FILE_NAME,
    FRAMEWORK,
    LOCATIONS_BY_TOPIC,
    WEIGHTING_OTHER_THAN_ONE,
)
from tests.acceptance.drivers.write_warnings import FoundWarning, confirm_warned
from tests.acceptance.support.pypsa_files import (
    build_pypsa_network,
    write_pypsa_file,
    write_pypsa_file_with_curves,
)
from tz_ps_composer import Network, Project
from tz_ps_composer.logging_config import add_log_handler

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
        self._pypsa_network: pypsa.Network | None = None
        self._warnings: list[NetworkFileWarning] = []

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

    def has_file(self, file_name: str) -> None:
        raise NotImplementedError

    def imports(self, project: str, network: str, *, refusal_expected: bool) -> None:
        raise NotImplementedError

    def confirm_imported(self) -> None:
        raise NotImplementedError

    def confirm_import_refused(self, refusal: ImportRefusal) -> None:
        raise NotImplementedError

    def confirm_warnings(self, warnings: Sequence[FileWarning]) -> None:
        raise NotImplementedError

    def confirm_constraints(self, names: Sequence[str]) -> None:
        raise NotImplementedError

    def confirm_constraint(self, name: str, expression: str, description: str) -> None:
        raise NotImplementedError

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str
    ) -> None:
        raise NotImplementedError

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
