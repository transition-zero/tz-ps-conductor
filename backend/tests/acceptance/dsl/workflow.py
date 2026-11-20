from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import PassSolve, WorkflowDriver, WorkflowName
from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import optional

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_FRAMEWORK = "PyPSA"
_HOURS = 24
_PEAK_HOUR = 18
_BASE_LOAD_MW = 60.0
_PEAK_LOAD_MW = 100.0
_GAS_PRICE = 50.0
_GAS = "gas"
_BUS = "bus"
_STEP_MW = 20.0
_MAX_PASSES = 10
_WORKFLOWS: Mapping[str, WorkflowName] = {
    "one-solve": "one-solve",
    "raise-gas": "raise-gas",
    "price-check": "price-check",
}
_QUOTED = re.compile(r'"([^"]*)"')


def parse_step_keys(text: str) -> list[str]:
    """``"load", "solve" and "save"`` into its step keys."""
    return _QUOTED.findall(text)


class WorkflowDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._first_gas_mw = 0.0
        self._step_mw = _STEP_MW

    @property
    def _driver(self) -> WorkflowDriver:
        return self._root.drivers.workflow

    @property
    def _network(self) -> tuple[str, str]:
        return self._root.project.name, self._root.project.network_name

    def has_proving_network(self, gas_mw: float, generator: str | None = None) -> None:
        """One bus, 24 hours, a load of 60 MW that peaks at 100 MW in hour 18, and a gas
        generator at 50 EUR/MWh, named ``gas`` unless ``generator`` names it."""
        self._first_gas_mw = gas_mw
        load_mw = [_PEAK_LOAD_MW if hour == _PEAK_HOUR else _BASE_LOAD_MW for hour in range(_HOURS)]
        components: list[tuple[str, str, dict[str, object]]] = [
            ("Bus", _BUS, {}),
            ("Load", "demand", {"bus": _BUS, "p_set": load_mw}),
            (
                "Generator",
                optional(generator, default=_GAS),
                {"bus": _BUS, "p_nom": gas_mw, "marginal_cost": _GAS_PRICE},
            ),
        ]
        self._root.project.has_project()
        self._root.drivers.network.has_network(
            *self._network, _FRAMEWORK, build_snapshots(_HOURS, 1), components
        )

    def run_to_end(
        self, workflow: str, pass_limit: int | None = None, gas_price: float | None = None
    ) -> None:
        chosen = _WORKFLOWS[workflow]
        values: dict[str, float] = {}
        if chosen == "raise-gas":
            values = {
                "step_mw": self._step_mw,
                "max_passes": optional(pass_limit, default=_MAX_PASSES),
            }
        elif chosen == "price-check":
            values = {"gas_price": optional(gas_price, default=_GAS_PRICE)}
        self._driver.run_to_end(*self._network, chosen, values)

    def confirm_status(self, status: str) -> None:
        self._driver.confirm_status(status)

    def confirm_step_keys(self, step_keys: str) -> None:
        self._driver.confirm_step_keys(parse_step_keys(step_keys))

    def confirm_every_step_status(self, status: str) -> None:
        self._driver.confirm_every_step_status(status)

    def confirm_step_status(self, step_key: str, status: str) -> None:
        self._driver.confirm_step_status(step_key, status)

    def confirm_step_not_run(self, step_key: str) -> None:
        self._driver.confirm_step_not_run(step_key)

    def confirm_step_failed(self, step_key: str, error_type: str, word: str | None = None) -> None:
        self._driver.confirm_step_failed(step_key, error_type, word)

    def confirm_objective(self, step_key: str, objective: float) -> None:
        self._driver.confirm_objective(step_key, objective)

    def confirm_pass_solves(self, rows: Sequence[Mapping[str, str]]) -> None:
        self._driver.confirm_pass_solves(
            [PassSolve(int(row["pass"]), float(row["gas"]), row["status"]) for row in rows]
        )

    def confirm_last_pass(self, pass_number: int, status: str, gas_mw: float) -> None:
        self._driver.confirm_last_pass(PassSolve(pass_number, gas_mw, status))

    def confirm_infeasible_reasons(self, first: int, last: int, word: str) -> None:
        self._driver.confirm_infeasible_reasons(_list_passes(first, last), word)

    def confirm_infeasible_results(self, first: int, last: int) -> None:
        self._driver.confirm_infeasible_results(_list_passes(first, last))

    def confirm_result_networks(self, first: int, last: int, status: str) -> None:
        self._driver.confirm_result_networks(
            [
                PassSolve(number, self._calculate_gas_mw(number), status)
                for number in _list_passes(first, last)
            ]
        )

    def confirm_solver_logs(self, first: int, last: int, word: str) -> None:
        self._driver.confirm_solver_logs(_list_passes(first, last), word)

    def confirm_still_reads(self, first: int, last: int, status: str, later_step: str) -> None:
        passes = _list_passes(first, last)
        self._driver.confirm_ended_before(passes, later_step)
        for number in passes:
            self._driver.confirm_step_status(_build_solve_key(number), status)

    def confirm_current_solved(self, status: str, objective: float) -> None:
        self._driver.confirm_current_solved(*self._network, status, objective)

    def confirm_current_gas(self, gas_mw: float) -> None:
        self._driver.confirm_current_value(*self._network, ("Generator", _GAS), "p_nom", gas_mw)

    def confirm_written_by(self, step_key: str) -> None:
        self._driver.confirm_written_by(*self._network, step_key)

    def confirm_only_starting_version(self) -> None:
        self._driver.confirm_only_starting_version(*self._network)

    def _calculate_gas_mw(self, pass_number: int) -> float:
        return self._first_gas_mw + self._step_mw * (pass_number - 1)


def _list_passes(first: int, last: int) -> list[int]:
    return list(range(first, last + 1))


def _build_solve_key(pass_number: int) -> str:
    return f"raise-loop/{pass_number}/solve"
