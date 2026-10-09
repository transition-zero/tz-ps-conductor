from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import PureWindowsPath

from tz_ps_datawarehouse import ImportStore, NetworkAlreadyExistsError
from tz_ps_models import Framework, ImportRequest, NetworkImport, NetworkKey, UnknownFrameworkError

from tz_ps_composer.dependencies import get_file_loader
from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.project import ProjectFactory


@dataclass(frozen=True)
class NetworkImports:
    projects: ProjectFactory
    store: ImportStore
    staging: ImportStagingSpace

    def submit(
        self,
        project: str,
        name: str,
        chunks: Iterable[bytes],
        *,
        framework: str,
        file_name: str,
        max_bytes: int,
        title: str | None = None,
        description: str | None = None,
    ) -> NetworkImport:
        """Refuses what can be refused before a byte is staged: a missing project, a name
        the project holds, and a framework with no registration or no file reader. The
        name is checked again when the import runs, since another write may take it."""
        _validate_importable_framework(framework)
        owner = self.projects.get(project)
        if owner.has_network(name):
            raise NetworkAlreadyExistsError(NetworkKey(project=owner.name, name=name))
        staged_file = self.staging.write_staged_file(chunks, max_bytes=max_bytes)
        request = ImportRequest(
            project=owner.name,
            name=name,
            framework=framework,
            # Splits on both separators, for a client that sends the whole path.
            file_name=PureWindowsPath(file_name).name,
            staged_file=staged_file,
            title=title,
            description=description,
        )
        try:
            return self.store.submit(request)
        except BaseException:
            self.staging.discard(staged_file)
            raise

    def get(self, import_id: str) -> NetworkImport:
        return self.store.get(import_id)


def _validate_importable_framework(framework: str) -> None:
    Framework.validate_framework_name(framework)
    try:
        get_file_loader(framework)
    except ImportError as missing:
        raise UnknownFrameworkError(f"framework {framework!r} has no file reader installed") from (
            missing
        )
