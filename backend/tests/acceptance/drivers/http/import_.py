from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.drivers.interfaces import Weighting

_NOT_YET = "the http driver does not import PyPSA files yet"
_PYTHON_ONLY = "the http driver has no notebook to build a PyPSA network in"


class HttpImportDriver:
    def __init__(self, base_url: str, files: Path) -> None:
        self.base_url = base_url
        self._files = files

    def has_project(self, project: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_pypsa_file(self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_pypsa_network(
        self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def import_file(self, project: str, network: str, framework: str, path: Path | None) -> None:
        raise NotImplementedError(_NOT_YET)

    def import_network(self, project: str, network: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_no_warning_about(self, topic: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        raise NotImplementedError(_NOT_YET)
