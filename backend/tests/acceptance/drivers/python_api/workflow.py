from __future__ import annotations

import math
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from tz_ps_models import ComponentKey, LogSource, NetworkRef, StepRecord
from tz_ps_workflow import Branch, LoopBody, LoopInput, Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    Set,
    SolveResult,
    add_constraint,
    check_predicate,
    load,
    remove_constraint,
    save,
    solve,
    update_component,
    update_constraint,
)

from tests.acceptance.drivers.python_api.project import get_project
from tests.acceptance.drivers.solved_values import TOLERANCE
from tests.support.waits import wait_until
from tz_ps_conductor import get_runner

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from tests.acceptance.drivers.interfaces import PassSolve, WorkflowName
    from tz_ps_conductor import Network

_GAS: Final = "gas"
_GAS_KEY: Final = ComponentKey(component_type="Generator", name=_GAS)
_WIND_KEY: Final = ComponentKey(component_type="Generator", name="wind")
_GAS_CAP: Final = "gas-cap"
_OBJECTIVE_TOLERANCE_EUR: Final = 0.01
_CAPPED_GAS_PRICE: Final = 50.0
_LOOP: Final = "raise-loop"
_WHOLE_LOG: Final = 10_000


def _build_one_solve() -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _build_raise_gas() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "raise", update_component, LoopInput(), "Generator", _GAS, p_nom=Add(Var("step_mw"))
        )
    )
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float)
        .add_variable("max_passes", int)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name=_GAS),
        )
        .add_loop_until(_LOOP, max_passes=Var("max_passes"), body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_price_check() -> Workflow:
    cap = Branch().add_step(
        "cap-gas",
        update_component,
        Output("set-price"),
        "Generator",
        _GAS,
        marginal_cost=Set(_CAPPED_GAS_PRICE),
    )
    return (
        Workflow("price-check")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_price", float)
        .add_step("load", load, Var("base"))
        .add_step(
            "set-price",
            update_component,
            Output("load"),
            "Generator",
            _GAS,
            marginal_cost=Set(Var("gas_price")),
        )
        .add_condition(
            "if-expensive",
            Var("gas_price") > _CAPPED_GAS_PRICE,
            then=cap,
            otherwise=Branch(),
        )
        .add_step("solve", solve)
    )


def _build_cap_gas() -> Workflow:
    return (
        Workflow("cap-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("expression", str)
        .add_variable("cut", float)
        .add_step("load", load, Var("base"))
        .add_step("add-cap", add_constraint, name=_GAS_CAP, expression=Var("expression"))
        .add_step("halve", update_constraint, name=_GAS_CAP, bound=Scale(Var("cut")))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _build_uncap() -> Workflow:
    return (
        Workflow("uncap")
        .add_network_variable("base", framework="pypsa")
        .add_variable("constraint", str)
        .add_step("load", load, Var("base"))
        .add_step("uncap", remove_constraint, name=Var("constraint"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


_WORKFLOWS: Final[Mapping[WorkflowName, Callable[[], Workflow]]] = {
    "one-solve": _build_one_solve,
    "raise-gas": _build_raise_gas,
    "price-check": _build_price_check,
    "cap-gas": _build_cap_gas,
    "uncap": _build_uncap,
}
_INTEGER_VARIABLES: Final = frozenset({"max_passes"})


def _build_solve_key(pass_number: int) -> str:
    return f"{_LOOP}/{pass_number}/solve"


def _read_gas_mw(network: Network) -> object:
    return network.model.find_value(_GAS_KEY, "p_nom")


def _is_close(found: object, expected: float) -> bool:
    return isinstance(found, int | float) and math.isclose(found, expected, abs_tol=TOLERANCE)


def _read_gas_dispatch(network: Network) -> list[float]:
    dispatch = network.model.find_value(_GAS_KEY, "p")
    if dispatch is None or isinstance(dispatch, str | int | float):
        raise AssertionError(
            f"expected the gas to hold a dispatch for each hour, found {dispatch!r}"
        )
    return [float(value) for value in dispatch]


def _is_same_solve(found: object, expected: object, tolerance: float = TOLERANCE) -> bool:
    return (
        isinstance(found, int | float)
        and isinstance(expected, int | float)
        and math.isclose(found, expected, rel_tol=TOLERANCE, abs_tol=tolerance)
    )


def _confirm_gas_energy(network: Network, energy_mwh: float, where: str) -> None:
    found = sum(_read_gas_dispatch(network))
    if not _is_same_solve(found, energy_mwh):
        raise AssertionError(f"expected {energy_mwh} MWh of gas in {where}, found {found}")


class PythonWorkflowDriver:
    def __init__(self) -> None:
        self._run: WorkflowRun | None = None

    def run_to_end(
        self,
        project: str,
        network: str,
        workflow: WorkflowName,
        values: Mapping[str, float | str],
    ) -> None:
        held = get_project(project)
        variables: dict[str, Any] = {
            name: int(value) if name in _INTEGER_VARIABLES else value
            for name, value in values.items()
        }
        base = NetworkRef(project=held.name, name=network)
        run = _WORKFLOWS[workflow]().run(project=held.name, base=base, **variables)
        self._run = run
        # A loop of five solves can outlast one deadline on a busy machine, so the deadline
        # runs again each time the run records a step: it catches a run that stops moving.
        while not run.get_status().status.is_terminal:
            held_steps = self._list_records()
            try:
                wait_until(
                    partial(self._has_moved, held_steps),
                    "the next step or the end of the workflow run",
                )
            except AssertionError as error:
                raise AssertionError(
                    f"{error}: found {run.get_status()}, with the steps {held_steps}"
                ) from None

    def _has_moved(self, held_steps: list[StepRecord]) -> bool:
        run = self._get_run()
        return run.get_status().status.is_terminal or run.list_step_statuses() != held_steps

    def confirm_status(self, status: str) -> None:
        found = self._get_run().get_status()
        if found.status != status:
            raise AssertionError(
                f"expected the workflow run to end {status!r}, found {found}, "
                f"with the steps {self._list_records()}"
            )

    def confirm_step_keys(self, step_keys: Sequence[str]) -> None:
        found = [record.step_key for record in self._list_records()]
        if found != list(step_keys):
            raise AssertionError(f"expected the steps {list(step_keys)}, found {found}")

    def confirm_every_step_status(self, status: str) -> None:
        found = {record.step_key: record.status for record in self._list_records()}
        if not found or set(found.values()) != {status}:
            raise AssertionError(f"expected every step to read {status!r}, found {found}")

    def confirm_step_status(self, step_key: str, status: str) -> None:
        found = self._get_record(step_key)
        if found.status != status:
            raise AssertionError(
                f"expected the step {step_key!r} to read {status!r}, found {found}"
            )

    def confirm_step_not_run(self, step_key: str) -> None:
        found = self._find_record(step_key)
        if found is not None:
            raise AssertionError(f"expected the step {step_key!r} not to run, found {found}")

    def confirm_step_failed(self, step_key: str, error_type: str, word: str | None) -> None:
        found = self._get_record(step_key)
        failed = (found.status, found.error_type) == ("failed", error_type)
        if not failed or (word is not None and word not in (found.error_message or "")):
            raise AssertionError(
                f"expected the step {step_key!r} to fail with {error_type!r}, with a message "
                f"that names {word!r}, found {found}"
            )

    def confirm_objective(self, step_key: str, objective: float) -> None:
        found = self._get_solve_result(step_key).objective
        if found is None or not math.isclose(found, objective, abs_tol=TOLERANCE):
            raise AssertionError(
                f"expected the objective of the step {step_key!r} to be {objective}, found {found}"
            )

    def confirm_pass_solves(self, solves: Sequence[PassSolve]) -> None:
        found = [
            (record.step_key, record.status)
            for record in self._list_records()
            if record.step_key.startswith(f"{_LOOP}/") and record.step_key.endswith("/solve")
        ]
        expected = [(_build_solve_key(each.pass_number), each.status) for each in solves]
        if found != expected:
            raise AssertionError(f"expected the solves {expected}, found {found}")
        self.confirm_result_networks(solves)

    def confirm_last_pass(self, solve: PassSolve) -> None:
        passes = {
            int(record.step_key.split("/")[1])
            for record in self._list_records()
            if record.step_key.startswith(f"{_LOOP}/")
        }
        if max(passes, default=0) != solve.pass_number:
            raise AssertionError(f"expected the last pass {solve.pass_number}, found {passes}")
        self.confirm_step_status(_build_solve_key(solve.pass_number), solve.status)
        gas_mw = _read_gas_mw(self._get_solve_result(_build_solve_key(solve.pass_number)).network)
        if not _is_close(gas_mw, solve.gas_mw):
            raise AssertionError(
                f"expected the solve of pass {solve.pass_number} at {solve.gas_mw} MW of gas, "
                f"found {gas_mw}"
            )

    def confirm_infeasible_reasons(self, pass_numbers: Sequence[int], word: str) -> None:
        for number in pass_numbers:
            found = self._get_record(_build_solve_key(number))
            if found.status != "infeasible" or word not in (found.detail or ""):
                raise AssertionError(
                    f"expected the solve of pass {number} infeasible, with a reason that names "
                    f"{word!r}, found {found}"
                )

    def confirm_infeasible_results(self, pass_numbers: Sequence[int]) -> None:
        for number in pass_numbers:
            key = _build_solve_key(number)
            result = self._get_solve_result(key)
            reason = self._get_record(key).detail
            found = (result.is_feasible, result.detail, result.objective)
            if found != (False, reason, None):
                raise AssertionError(
                    f"expected the result of pass {number} not feasible, with the reason "
                    f"{reason!r} and no objective, found {found}"
                )

    def confirm_result_networks(self, solves: Sequence[PassSolve]) -> None:
        for expected in solves:
            network = self._get_solve_result(_build_solve_key(expected.pass_number)).network
            found = (_read_gas_mw(network), network.model.status)
            if not _is_close(found[0], expected.gas_mw) or found[1] != expected.status:
                raise AssertionError(
                    f"expected the network of pass {expected.pass_number} at {expected.gas_mw} "
                    f"MW of gas, {expected.status!r}, found {found}"
                )

    def confirm_solver_logs(self, pass_numbers: Sequence[int], word: str) -> None:
        for number in pass_numbers:
            run_id = self._get_solve_result(_build_solve_key(number)).run_id
            lines = get_runner().runs.read_log(run_id, limit=_WHOLE_LOG).lines
            solver = [line.text for line in lines if line.source is LogSource.SOLVER]
            if not any(word in text.lower() for text in solver):
                raise AssertionError(
                    f"expected a line from the solver of pass {number} naming {word!r}, "
                    f"found {solver}"
                )

    def confirm_ended_before(self, pass_numbers: Sequence[int], step_key: str) -> None:
        later = self._get_record(step_key)
        for number in pass_numbers:
            found = self._get_record(_build_solve_key(number))
            if found.finished_at is None or found.finished_at > later.started_at:
                raise AssertionError(
                    f"expected the solve of pass {number} to end before {later}, found {found}"
                )

    def confirm_current_solved(
        self, project: str, network: str, status: str, objective: float
    ) -> None:
        current = get_project(project).get_network(network)
        found = (current.model.status, current.objective)
        if found[0] != status or found[1] is None:
            raise AssertionError(f"expected {status!r} and objective {objective}, found {found}")
        if not math.isclose(found[1], objective, abs_tol=TOLERANCE):
            raise AssertionError(f"expected {status!r} and objective {objective}, found {found}")

    def confirm_current_value(
        self, project: str, network: str, component: tuple[str, str], attribute: str, value: float
    ) -> None:
        key = ComponentKey(component_type=component[0], name=component[1])
        found = get_project(project).get_network(network).model.find_value(key, attribute)
        if not _is_close(found, value):
            raise AssertionError(f"expected {component} to hold {attribute} {value}, found {found}")

    def confirm_written_by(self, project: str, network: str, step_key: str) -> None:
        info = get_project(project).get_network(network).version_info
        run = self._get_run()
        found = (
            None if info is None else info.authoring_step,
            None if info is None else info.parent_version_id,
        )
        authoring = None if found[0] is None else (found[0].workflow_run_id, found[0].step_key)
        expected = ((run.run_id, step_key), self._read_starting_version())
        if (authoring, found[1]) != expected:
            raise AssertionError(
                f"expected the version written by {expected[0]} after {expected[1]}, found {info}"
            )

    def confirm_only_starting_version(self, project: str, network: str) -> None:
        versions = get_project(project).list_versions(network)
        found = [version.version_id for version in versions]
        if found != [self._read_starting_version()]:
            raise AssertionError(
                f"expected only the version {self._read_starting_version()}, found {found}"
            )

    def confirm_gas_energy(self, step_key: str, energy_mwh: float) -> None:
        network = self._get_solve_result(step_key).network
        _confirm_gas_energy(network, energy_mwh, f"the result of the solve {step_key!r}")

    def confirm_current_gas_energy(self, project: str, network: str, energy_mwh: float) -> None:
        current = get_project(project).get_network(network)
        _confirm_gas_energy(current, energy_mwh, "the current version")

    def confirm_solve_matches_current(self, project: str, network: str, step_key: str) -> None:
        solved = self._get_solve_result(step_key).network
        current = get_project(project).get_network(network)
        found = [
            (
                compared.objective,
                compared.model.find_value(_WIND_KEY, "p_nom_opt"),
                _read_gas_dispatch(compared),
            )
            for compared in (solved, current)
        ]
        (objective, wind_mw, gas), (expected_objective, expected_wind_mw, expected_gas) = found
        is_same = (
            _is_same_solve(objective, expected_objective, _OBJECTIVE_TOLERANCE_EUR)
            and _is_same_solve(wind_mw, expected_wind_mw)
            and len(gas) == len(expected_gas)
            and all(_is_same_solve(a, b) for a, b in zip(gas, expected_gas, strict=True))
        )
        if not is_same:
            raise AssertionError(
                f"expected the solve {step_key!r} to give the objective, the wind and the gas of "
                f"the current version, {found[1]}, found {found[0]}"
            )

    def _read_starting_version(self) -> object:
        base = self._get_run().values["base"]
        if not isinstance(base, NetworkRef):
            raise AssertionError(f"expected the run to start from a network, found {base!r}")
        return base.version_id

    def _get_run(self) -> WorkflowRun:
        if self._run is None:
            raise AssertionError("expected a workflow run, found none")
        return self._run

    def _list_records(self) -> list[StepRecord]:
        return self._get_run().list_step_statuses()

    def _find_record(self, step_key: str) -> StepRecord | None:
        return next(
            (record for record in self._list_records() if record.step_key == step_key), None
        )

    def _get_record(self, step_key: str) -> StepRecord:
        found = self._find_record(step_key)
        if found is None:
            raise AssertionError(f"expected the step {step_key!r}, found {self._list_records()}")
        return found

    def _get_solve_result(self, step_key: str) -> SolveResult:
        found = self._get_run().get_step_output(step_key)
        if not isinstance(found, SolveResult):
            raise AssertionError(f"expected a solve result of {step_key!r}, found {found!r}")
        return found
