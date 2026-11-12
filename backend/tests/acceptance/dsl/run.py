from __future__ import annotations

import re
from collections.abc import Mapping
from typing import TYPE_CHECKING

from pydantic import JsonValue

from tests.acceptance.drivers.interfaces import RunDriver, SeriesKey
from tests.acceptance.dsl.templates import TEMPLATES, Reference

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.dsl.root import Dsl
    from tests.acceptance.dsl.templates import NetworkTemplate

_SOLVER_BY_FRAMEWORK: Mapping[str, Mapping[str, JsonValue]] = {
    "PyPSA": {"solver": "highs"},
    "Calliope": {},
}

_COMPONENT = re.compile(r'(?P<component_type>\w+) "(?P<name>[^"]+)"')

_COMPONENT_TYPES = {"generator": "Generator", "load": "Load"}

_BUILT_INS = frozenset({"capacity_factor", "curtailment"})
"""Derived values PyPSA reports as statistics, which a scenario can name as it names a
measure."""

_COLLAPSED_MEASURE = re.compile(r"(?P<function>\w+)\((?P<measure>\w+)\)")

_OUTPUTS: Mapping[str, tuple[SeriesKey, ...]] = {
    "wind": (("Generator", "wind", "p"),),
    "load": (("Load", "demand", "p"),),
}
"""The outputs each word of a share names, in the networks of the templates."""

_SNAPSHOT_WEIGHTINGS = {"objective weighting": "objective", "generators weighting": "generators"}
_UNWEIGHTED = "every snapshot weighted 1"


class RunDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._template: NetworkTemplate | None = None
        self._framework = "PyPSA"
        self._snapshots: Sequence[str] = ()

    @property
    def _driver(self) -> RunDriver:
        return self._root.drivers.run

    def hold_template(self, template: NetworkTemplate) -> None:
        self._template = template
        self._framework = template.framework

    def hold_framework(self, framework: str) -> None:
        self._framework = framework

    def hold_snapshots(self, snapshots: Sequence[str]) -> None:
        self._snapshots = snapshots

    def solve(self) -> None:
        held: Mapping[str, JsonValue] = (
            {} if self._template is None else self._template.solve_params
        )
        self._driver.solve(
            self._root.project.name,
            self._root.project.network_name,
            self._framework,
            {**_get_solver_params(self._framework), **held},
        )

    def confirm_succeeded(self) -> None:
        self._driver.confirm_succeeded()

    def confirm_objective_matches_reference(
        self, template: str, constraints: Sequence[str] = ()
    ) -> None:
        reference = _get_reference(template)
        objective = (
            reference.constrained_objectives.get(tuple(constraints))
            if constraints
            else reference.objective
        )
        if objective is None:
            raise ValueError(
                f"template {template!r} records no reference objective with constraints "
                f"{list(constraints)}"
            )
        self._driver.confirm_objective_matches_reference(objective)

    def confirm_constraint_binding(self, name: str) -> None:
        self._driver.confirm_constraint_binding(name)

    def confirm_share(self, supply: str, demand: str, share: float, weighting: str) -> None:
        self._driver.confirm_share(
            _OUTPUTS[supply], _OUTPUTS[demand], self._read_weights(weighting), share
        )

    def confirm_not_share(self, supply: str, demand: str, share: float, weighting: str) -> None:
        self._driver.confirm_not_share(
            _OUTPUTS[supply], _OUTPUTS[demand], self._read_weights(weighting), share
        )

    def confirm_prices_match_reference(self, template: str) -> None:
        prices = _get_reference(template).prices
        if not prices:
            raise ValueError(f"template {template!r} records no reference prices")
        self._driver.confirm_prices_match_reference(prices)

    def confirm_measure_matches_reference(
        self, measure: str, component: str, template: str
    ) -> None:
        if measure in _BUILT_INS:
            self.confirm_derived_value_matches_reference(measure, component, template)
            return
        component_type, name = _parse_component(component)
        values = _get_reference(template).measures.get((measure, component_type, name))
        if values is None:
            raise ValueError(f"template {template!r} records no {measure} of {component}")
        self._driver.confirm_measure_matches_reference(measure, component_type, name, values)

    def confirm_measure_sums_to_total(self, measure: str, component: str) -> None:
        self._driver.confirm_measure_sums_to_total(measure, *_parse_component(component))

    def confirm_derived_value_matches_reference(
        self, built_in: str, component: str, template: str
    ) -> None:
        component_type, name = _parse_component(component)
        values = _get_reference(template).derived_values.get((built_in, component_type, name))
        if values is None:
            raise ValueError(f"template {template!r} records no {built_in} of {component}")
        self._driver.confirm_derived_value_matches(
            f"{built_in}({_build_selection(component_type, name)})", values
        )

    def confirm_derived_value_is_measure_total(
        self, expression: str, component: str, measure: str, measured: str
    ) -> None:
        """``expression`` applies a function to a measure, as ``sum(supply)``, and the
        derived value reads that measure of ``component``."""
        parsed = _COLLAPSED_MEASURE.fullmatch(expression)
        if parsed is None:
            raise ValueError(f"{expression!r} applies no function to a measure")
        selection = _build_selection(*_parse_component(component))
        self._driver.confirm_derived_value_is_measure_total(
            f"{parsed['function']}({parsed['measure']}({selection}))",
            measure,
            *_parse_component(measured),
        )

    def confirm_idle_snapshots(self, generator: str, count: int) -> None:
        self._driver.confirm_idle_snapshots(generator, count)

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        self._driver.confirm_link_delay(link, snapshots)

    def confirm_solve_refused(self, weighting: str, position: int) -> None:
        if not 1 <= position <= len(self._snapshots):
            raise ValueError(
                f"the scenario's network has {len(self._snapshots)} snapshots, not a "
                f"snapshot {position}"
            )
        index = position - 1
        self._driver.confirm_solve_refused(f"{weighting}[{index}]", self._snapshots[index])

    def _read_weights(self, weighting: str) -> list[float]:
        """``weighting`` is the modeller's words, as ``generators weighting``."""
        network = self._root.network
        if weighting in _SNAPSHOT_WEIGHTINGS:
            return network.read_weighting(_SNAPSHOT_WEIGHTINGS[weighting])
        if weighting == _UNWEIGHTED:
            return [1.0] * network.count_snapshots()
        raise ValueError(f"{weighting!r} names no weighting")


def _get_solver_params(framework: str) -> Mapping[str, JsonValue]:
    """A framework name is matched whatever its case, as Composer matches it."""
    for name, params in _SOLVER_BY_FRAMEWORK.items():
        if name.casefold() == framework.casefold():
            return params
    raise ValueError(f"{framework!r} names no framework the run DSL solves")


def _get_reference(template: str) -> Reference:
    return TEMPLATES[template].reference


def _build_selection(component_type: str, name: str) -> str:
    return f'{component_type}["{name}"]'


def _parse_component(component: str) -> tuple[str, str]:
    """``component`` is the modeller's words, as ``generator "gas"``."""
    parsed = _COMPONENT.fullmatch(component)
    if parsed is None or parsed["component_type"] not in _COMPONENT_TYPES:
        raise ValueError(f"{component!r} names no component")
    return _COMPONENT_TYPES[parsed["component_type"]], parsed["name"]
