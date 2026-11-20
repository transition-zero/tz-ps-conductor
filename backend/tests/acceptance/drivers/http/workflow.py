from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from tests.acceptance.drivers.interfaces import PassSolve, WorkflowName

_PYTHON_ONLY = "the API reads workflow runs and starts none, so only the library runs a workflow"


class HttpWorkflowDriver:
    def run_to_end(
        self,
        project: str,
        network: str,
        workflow: WorkflowName,
        values: Mapping[str, float | str],
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_status(self, status: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_step_keys(self, step_keys: Sequence[str]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_every_step_status(self, status: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_step_status(self, step_key: str, status: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_step_not_run(self, step_key: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_step_failed(self, step_key: str, error_type: str, word: str | None) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_objective(self, step_key: str, objective: float) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_pass_solves(self, solves: Sequence[PassSolve]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_last_pass(self, solve: PassSolve) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_infeasible_reasons(self, pass_numbers: Sequence[int], word: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_infeasible_results(self, pass_numbers: Sequence[int]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_result_networks(self, solves: Sequence[PassSolve]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_solver_logs(self, pass_numbers: Sequence[int], word: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_ended_before(self, pass_numbers: Sequence[int], step_key: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_current_solved(
        self, project: str, network: str, status: str, objective: float
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_current_value(
        self, project: str, network: str, component: tuple[str, str], attribute: str, value: float
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_written_by(self, project: str, network: str, step_key: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_only_starting_version(self, project: str, network: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_gas_energy(self, step_key: str, energy_mwh: float) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_current_gas_energy(self, project: str, network: str, energy_mwh: float) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_solve_matches_current(self, project: str, network: str, step_key: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)
