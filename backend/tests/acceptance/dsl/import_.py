from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import Curve, ImportDriver, Weighting, WriteWarning
from tests.acceptance.dsl.component import parse_curve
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
        self._imported = _NETWORK
        self._curves: dict[str, Curve] = {}

    @property
    def _driver(self) -> ImportDriver:
        return self._root.drivers.import_

    def has_pypsa_file(self, weightings: Mapping[str, Weighting]) -> None:
        self._driver.has_pypsa_file(build_snapshots(_SNAPSHOTS, _SPACING_HOURS), weightings)

    def has_pypsa_file_with_generator(self, generator: str, nominal_power: float) -> None:
        self._driver.has_pypsa_file(
            build_snapshots(_SNAPSHOTS, _SPACING_HOURS), {}, (generator, nominal_power)
        )

    def has_pypsa_file_with_curve(self, generator: str, attribute: str, curve: str) -> None:
        """Each call adds a generator to the file, which holds every curve given so far."""
        self._curves[generator] = parse_curve(curve)
        self._driver.has_pypsa_file_with_curves(attribute, self._curves)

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
        self._import_file(network, _FRAMEWORK, LEGACY_PYPSA_FILES[weighting])

    def import_network(self, network: str | None = None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._imported = name
        self._driver.import_network(project, name)
        self._root.drivers.network.has_imported_network(project, name)

    def confirm_no_warning_about(self, topic: str) -> None:
        self._driver.confirm_no_warning_about(topic)

    def confirm_warned_below_zero(
        self, attribute: str, component_type: str, name: str, value: float
    ) -> None:
        location = self._root.component.build_location(component_type, name, attribute)
        self._driver.confirm_warned([WriteWarning("below zero", location, value)])

    def confirm_warned_not_rising(self, attribute: str, component_type: str, name: str) -> None:
        location = self._root.component.build_location(component_type, name, attribute)
        self._driver.confirm_warned([WriteWarning("not rising", location)])

    def confirm_imported_curve(
        self, component_type: str, name: str, attribute: str, curve: str | None
    ) -> None:
        self._root.component.confirm_curve_in(
            self._imported, component_type, name, attribute, curve
        )

    def confirm_imported_no_single_value(
        self, component_type: str, name: str, attribute: str
    ) -> None:
        self._root.component.confirm_no_single_value_in(
            self._imported, component_type, name, attribute
        )

    def confirm_imported_value(
        self, component_type: str, name: str, attribute: str, value: float
    ) -> None:
        self._root.component.confirm_value_in(
            self._imported, component_type, name, attribute, value
        )

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        self._driver.confirm_weightings_unchanged_against_unweighted()

    def _import_file(self, network: str | None, framework: str, path: Path | None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._imported = name
        self._driver.import_file(project, name, framework, path)
        self._root.drivers.network.has_imported_network(project, name)
