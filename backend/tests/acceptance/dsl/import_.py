from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    Curve,
    FileWarning,
    ImportDriver,
    ImportRefusal,
    Weighting,
    WriteWarning,
)
from tests.acceptance.dsl.component import COMPONENT_TYPES, parse_curve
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
_FILE_NAMES = {
    "holding 2 buses and 1 generator": "small-net.nc",
    "whose network has no name": "unnamed-network.nc",
    'whose network is named "elsewhere"': "named-network.nc",
    "holding no components": "empty.nc",
    "whose snapshots are 2 hourly datetimes from 2013-01-01": "dated.nc",
    "whose snapshots are the text 2013-01-01T00:00 and 2013-01-01T01:00": "labelled.nc",
    "whose buses carry a column PyPSA does not declare": "undeclared-column.nc",
    "whose snapshots each name a period and a time": "multi-period.nc",
    "that is not a network": "garbage.nc",
    "holding only valid values": "valid-values.nc",
    'holding text where generator "g0" takes a number': "text-in-a-number.nc",
    'holding text in the p_max_pu series of generator "g0"': "text-in-a-series.nc",
    "holding a carrier with no name": "unnamed-row.nc",
    "holding a generator whose name ends with whitespace": "whitespace-in-a-name.nc",
    "holding a generator whose name is another's once stripped": (
        "names-the-same-once-stripped.nc"
    ),
    'carrying the constraints "cap" and "share" in its meta': "constraints-in-meta.nc",
    'carrying "cap" under the conductor key and "share" under the composer key': (
        "constraints-under-both-keys.nc"
    ),
    'carrying the constraint "cap" and one naming a component type PyPSA lacks': (
        "one-bad-constraint.nc"
    ),
    "whose constraints are not a list": "malformed-constraints.nc",
    "whose constraints are null": "null-constraints.nc",
    "whose composer value is not an object": "composer-not-an-object.nc",
    'carrying the constraints "cap" and "CAP" in its meta': "constraints-repeated-in-case.nc",
    "whose meta is not JSON": "meta-not-json.nc",
    "whose meta is a JSON list": "meta-not-an-object.nc",
}
_CALLIOPE = "Calliope"
_CALLIOPE_EXAMPLES = {"national-scale": "national_scale.nc", "urban-scale": "urban_scale.nc"}
_CALLIOPE_CHANGES = {
    "the time is clustered": "time-clustered.nc",
    "the time is resampled": "resampled.nc",
    'the mode is "operate"': "operate-mode.nc",
    "a custom-maths parameter varies over timesteps": "seasonal-factor-series.nc",
    "a transmission link's flow_cap_max differs between its two nodes": ("split-link-capacity.nc"),
    'the Calliope version is "0.6.10"': "calliope-0.6.10.nc",
    "an input no maths declares is added": "undeclared-ratio.nc",
    "an undeclared input varies over timesteps": "undeclared-series.nc",
}
_QUOTED = re.compile(r'"([^"]+)"')
_REFUSALS: dict[str, ImportRefusal] = {
    "the file is not a network file": "not a network file",
    "the snapshots are not one list": "snapshots not one list",
}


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

    def has_file(self, description: str) -> None:
        self._driver.has_file(_FRAMEWORK, _FILE_NAMES[description])

    def has_example_file(self, file_name: str) -> None:
        self._driver.has_file(_FRAMEWORK, file_name)

    def has_calliope_example(self, example: str) -> None:
        self._driver.has_file(_CALLIOPE, _CALLIOPE_EXAMPLES[example])

    def has_changed_calliope_file(self, change: str) -> None:
        self._driver.has_file(_CALLIOPE, _CALLIOPE_CHANGES[change])

    def imports(self, network: str | None = None) -> None:
        name = optional(network, default=_NETWORK)
        project = self._root.project.name
        self._driver.imports(project, name, refusal_expected=False)
        self._imported = name
        self._root.project.hold_network_name(name)
        self._root.drivers.network.has_imported_network(project, name)

    def tries_to_import(self, network: str | None = None) -> None:
        self._driver.imports(
            self._root.project.name, optional(network, default=_NETWORK), refusal_expected=True
        )

    def confirm_imported(self) -> None:
        self._driver.confirm_imported()

    def confirm_import_refused(self, reason: str) -> None:
        self._driver.confirm_import_refused(_REFUSALS[reason])

    def confirm_refused_as_unrepresentable(self, named: str) -> None:
        """``named`` is each text the refusal names, quoted and joined by ``and``."""
        self._driver.confirm_import_refused("not representable", _QUOTED.findall(named))

    def confirm_warned_at(self, texts: str, locations: str) -> None:
        """One warning at each of ``locations``, each naming every one of ``texts``. Both
        are quoted and joined by ``and``."""
        named = tuple(_QUOTED.findall(texts))
        self._driver.confirm_warnings(
            [FileWarning(location, named) for location in _QUOTED.findall(locations)]
        )

    def confirm_transmission_techs(self, count: int) -> None:
        self._driver.confirm_transmission_techs(count)

    def confirm_custom_maths(self, entries: Sequence[str]) -> None:
        self._driver.confirm_custom_maths(entries)

    def confirm_undeclared_as_in_file(self, attribute: str) -> None:
        self._driver.confirm_undeclared_as_in_file(attribute)

    def confirm_held_by_no_component(self, attribute: str) -> None:
        self._driver.confirm_held_by_no_component(attribute)

    def confirm_warnings(self, warnings: Sequence[tuple[str, Sequence[str]]]) -> None:
        """Each warning is its location and the texts its message holds."""
        self._driver.confirm_warnings(
            [FileWarning(location, tuple(texts)) for location, texts in warnings]
        )

    def confirm_warned_value_left_out(self, location: str, texts: Sequence[str]) -> None:
        self._driver.confirm_warnings([FileWarning(location, tuple(texts), value_left_out=True)])

    def confirm_constraints(self, names: Sequence[str]) -> None:
        self._driver.confirm_constraints(names)

    def confirm_constraint(self, name: str, expression: str, description: str) -> None:
        self._driver.confirm_constraint(name, expression, description)

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str | float
    ) -> None:
        self._driver.confirm_undeclared_kept(COMPONENT_TYPES[component_type], name, column, value)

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
