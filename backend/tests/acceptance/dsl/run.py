from __future__ import annotations

from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import RunDriver
from tests.acceptance.dsl.templates import TEMPLATES, Reference

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from pydantic import JsonValue

    from tests.acceptance.dsl.root import Dsl
    from tests.acceptance.dsl.templates import NetworkTemplate

_SOLVER = {"solver": "highs"}


class RunDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._template: NetworkTemplate | None = None
        self._snapshots: Sequence[str] = ()

    @property
    def _driver(self) -> RunDriver:
        return self._root.drivers.run

    def hold_template(self, template: NetworkTemplate) -> None:
        self._template = template

    def hold_snapshots(self, snapshots: Sequence[str]) -> None:
        self._snapshots = snapshots

    def solve(self) -> None:
        held: Mapping[str, JsonValue] = (
            {} if self._template is None else self._template.solve_params
        )
        self._driver.solve(
            self._root.project.name, self._root.project.network_name, {**_SOLVER, **held}
        )

    def confirm_succeeded(self) -> None:
        self._driver.confirm_succeeded()

    def confirm_objective_matches_reference(self, template: str) -> None:
        objective = _get_reference(template).objective
        if objective is None:
            raise ValueError(f"template {template!r} records no reference objective")
        self._driver.confirm_objective_matches_reference(objective)

    def confirm_prices_match_reference(self, template: str) -> None:
        prices = _get_reference(template).prices
        if not prices:
            raise ValueError(f"template {template!r} records no reference prices")
        self._driver.confirm_prices_match_reference(prices)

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


def _get_reference(template: str) -> Reference:
    return TEMPLATES[template].reference
