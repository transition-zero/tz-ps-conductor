from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import ImportDriver, Weighting
from tests.acceptance.dsl.templates import (
    LEGACY_PYPSA_FILES,
    TEMPLATES,
    FileTemplate,
    build_snapshots,
)
from tests.acceptance.support.alias import optional

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.dsl.root import Dsl

PYPSA_WEIGHTINGS = ("objective", "generators", "stores")
_FRAMEWORK = "PyPSA"
_NETWORK = "imported"
_SNAPSHOTS = 4
_SPACING_HOURS = 3


class ImportDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root

    @property
    def _driver(self) -> ImportDriver:
        return self._root.drivers.import_

    def has_pypsa_file(self, weightings: Mapping[str, Weighting]) -> None:
        self._driver.has_pypsa_file(build_snapshots(_SNAPSHOTS, _SPACING_HOURS), weightings)

    def has_pypsa_network(self, weightings: Mapping[str, Weighting]) -> None:
        self._driver.has_pypsa_network(build_snapshots(_SNAPSHOTS, _SPACING_HOURS), weightings)

    def import_file(self, template: str | None = None, network: str | None = None) -> None:
        if template is None:
            self._import_file(network, _FRAMEWORK, None)
            return
        chosen = TEMPLATES[template]
        if not isinstance(chosen, FileTemplate):
            raise ValueError(f"template {template!r} is built, not read from a file")
        self._import_file(network, chosen.framework, chosen.path)

    def import_legacy_file(self, weighting: float, network: str | None = None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._driver.import_legacy_file(project, name, LEGACY_PYPSA_FILES[weighting])
        self._root.drivers.network.has_imported_network(project, name)

    def import_network(self, network: str | None = None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._driver.import_network(project, name)
        self._root.drivers.network.has_imported_network(project, name)

    def confirm_no_warning_about(self, topic: str) -> None:
        self._driver.confirm_no_warning_about(topic)

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        self._driver.confirm_weightings_unchanged_against_unweighted()

    def _import_file(self, network: str | None, framework: str, path: Path | None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._driver.import_file(project, name, framework, path)
        self._root.drivers.network.has_imported_network(project, name)
