from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from functools import partial
from typing import TYPE_CHECKING

import numpy as np
from pydantic import JsonValue
from tz_ps_datawarehouse import IdempotencyConflictError
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    OBJECTIVE,
    RESULTS_RUN_ID,
    ComponentKey,
    DerivedValue,
    FailureReason,
    JobStatus,
    LogSource,
    MethodPrecondition,
    NetworkRef,
    NetworkStatus,
    Run,
    RunValuesQuery,
    RunView,
    StoredVersionInput,
)
from tz_ps_models.errors import (
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    InvalidSolveParamsError,
    MethodNotApplicableError,
    UnknownMethodError,
)
from tz_ps_runner import (
    RunCancelledError,
    RunFinishedError,
    RunHasNoResultsError,
    RunNotFinishedError,
    RunWritingResultsError,
    RunWroteNoResultsError,
)
from tz_ps_testing.solver_harness import (
    Instruction,
    SolveUntilCancelled,
    is_next_run_instructed,
    is_run_instruction_claimed,
    write_next_run_instruction,
)

from tests.acceptance.drivers import constraint_results
from tests.acceptance.drivers.derived_value_results import (
    CalculatedValue,
    confirm_cells,
    confirm_only_row_total,
    confirm_problem,
    confirm_row_total,
    confirm_total,
    find_calculated,
)
from tests.acceptance.drivers.interfaces import (
    CancelRefusal,
    ExpressionProblem,
    ResultsRefusal,
    SubmissionRefusal,
)
from tests.acceptance.drivers.python_api.listing import find_network_summary
from tests.acceptance.drivers.python_api.network import describe_calculated
from tests.acceptance.drivers.run_logs import confirm_log_line_count, confirm_log_read_whole
from tests.acceptance.drivers.solved_values import (
    TOLERANCE,
    confirm_counts_kept,
    confirm_delay,
    confirm_differ,
    confirm_exceeds,
    confirm_groups,
    confirm_idle_snapshots,
    confirm_no_values_per_snapshot,
    confirm_node_labels,
    confirm_not_share,
    confirm_number,
    confirm_share,
    confirm_sums_to_total,
    confirm_values,
)
from tests.acceptance.drivers.solver_harness import build_report
from tests.support.waits import wait_until
from tz_ps_conductor import (
    NetworkNotFoundError,
    NetworkNotSolvedError,
    Project,
    ProjectNotFoundError,
)

if TYPE_CHECKING:
    from pathlib import Path

    from tz_ps_models import (
        DerivedValueResult,
        DerivedValueResults,
        MethodAvailability,
        RunValueTable,
        VersionId,
    )
    from tz_ps_models.expressions import Cells
    from tz_ps_runner import SolveRun

    from tests.acceptance.drivers.interfaces import (
        CellDimension,
        ConstraintNumbers,
        ConstraintRow,
        DerivedValueCells,
        DerivedValueEntry,
        GlobalConstraintNumbers,
        SeriesKey,
        VersionFinding,
    )
    from tz_ps_conductor import Network


_SUBMISSION_REFUSALS: Mapping[SubmissionRefusal, type[Exception]] = {
    "unknown method": UnknownMethodError,
    "no project": ProjectNotFoundError,
    "no network": NetworkNotFoundError,
    "key used": IdempotencyConflictError,
    "no results": MethodNotApplicableError,
}
_UNMET_PRECONDITIONS: Mapping[SubmissionRefusal, MethodPrecondition] = {
    "no results": MethodPrecondition.HAS_RESULTS
}
_RESULTS_REFUSALS: Mapping[ResultsRefusal, type[RunHasNoResultsError]] = {
    "not succeeded": RunNotFinishedError,
    "inputs changed": RunWroteNoResultsError,
    "cancelled": RunCancelledError,
}
_CANCEL_REFUSALS: Mapping[CancelRefusal, type[Exception]] = {"finished": RunFinishedError}
_WHOLE_LOG = 10_000
_SOLVE_REFUSALS = (
    InvalidSnapshotWeightingsError,
    InvalidNetworkValuesError,
    UnknownMethodError,
    IdempotencyConflictError,
    InvalidSolveParamsError,
    MethodNotApplicableError,
)


class PythonRunDriver:
    def __init__(self, solver_harness: Path) -> None:
        self._solver_harness = solver_harness
        self._instruction: Instruction | None = None
        self._run_instruction: Instruction | None = None
        self._project: Project | None = None
        self._network = ""
        self._run: SolveRun | None = None
        self._refusal: Exception | None = None
        self._submitted: NetworkRef | None = None
        self._runs: list[SolveRun] = []
        self._versions_before = 0
        self._cancel_refusal: Exception | None = None
        self._cancels: list[Exception | None] = []
        self._calculation: DerivedValueResults | None = None
        self._calculation_refusal: Exception | None = None
        self._calculated_network = ("", "")

    def has_solver_reporting(self, outputs: Mapping[SeriesKey, Sequence[float]]) -> None:
        self._instruction = build_report(outputs)

    def has_solver_solving_until_cancelled(self) -> None:
        self._instruction = SolveUntilCancelled()

    def solve(
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        self._send_run(project, network, params, None)
        if self._run is not None:
            self._get_run()

    def submit(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        *,
        method: str | None = None,
        idempotency_key: str | None = None,
    ) -> None:
        self._send_run(project, network, params, None, method, idempotency_key)

    def confirm_names_submitted_version(self) -> None:
        self._wait_until_every_run_ended()
        run_input = self._read_view().run.input
        found = run_input.network if isinstance(run_input, StoredVersionInput) else None
        if found is None or self._submitted is None or found != self._submitted:
            raise AssertionError(f"expected the run to name {self._submitted}, found {found}")

    def confirm_method(self, method: str) -> None:
        self._wait_until_every_run_ended()
        found = self._read_view().run.method
        if found != method:
            raise AssertionError(
                f"expected the run to solve with method {method!r}, found {found!r}"
            )

    def confirm_submission_refused(self, reason: SubmissionRefusal) -> None:
        self._wait_until_every_run_ended()
        expected = _SUBMISSION_REFUSALS[reason]
        if not isinstance(self._refusal, expected):
            raise AssertionError(
                f"expected the submission refused with a {expected.__name__}, found "
                f"{self._refusal!r} and the run {self._run}"
            )
        unmet = _UNMET_PRECONDITIONS.get(reason)
        if unmet is not None and getattr(self._refusal, "reason", None) is not unmet:
            raise AssertionError(
                f"expected the submission refused for precondition {unmet!r}, found "
                f"{self._refusal!r}"
            )

    def confirm_results_refused(self, reason: ResultsRefusal) -> None:
        run = self._run
        if run is None:
            raise AssertionError(f"expected a run of the network, found {self._refusal!r}")
        expected = _RESULTS_REFUSALS[reason]
        try:
            result = run.get_result()
        except RunHasNoResultsError as refusal:
            if type(refusal) is not expected:
                raise AssertionError(
                    f"expected the results refused with a {expected.__name__}, found {refusal!r}"
                ) from refusal
            return
        raise AssertionError(f"expected the results refused as {reason}, found {result}")

    def confirm_failed(self, reason: str, detail: str | None = None) -> None:
        attempt = self._read_ended_view().latest_attempt
        outcome = attempt.outcome
        found = None if outcome is None else outcome.failure_reason
        if attempt.status is not JobStatus.FAILED or found is not FailureReason(reason):
            raise AssertionError(f"expected the run to fail as {reason!r}, found {attempt}")
        error = None if outcome is None else outcome.detail
        if detail is not None and error != detail:
            raise AssertionError(f"expected the run's error {detail!r}, found {error!r}")

    def confirm_times_in_order(self) -> None:
        view = self._read_ended_view()
        times = [
            view.run.created_at,
            view.latest_attempt.started_at,
            view.latest_attempt.finished_at,
        ]
        held = [time for time in times if time is not None]
        if len(held) != len(times) or held != sorted(held):
            raise AssertionError(f"expected the run's times in order, found {times}")

    def confirm_measurements(self, objective: float) -> None:
        run = self._read_ended_view().run
        found, seconds = run.objective, run.solve_seconds
        if not isinstance(found, float) or not math.isclose(found, objective, rel_tol=TOLERANCE):
            raise AssertionError(f"expected the objective {objective!r}, found {run}")
        if seconds is None or seconds < 0:
            raise AssertionError(f"expected a solve time, found {run}")

    def confirm_no_measurements(self) -> None:
        run = self._read_ended_view().run
        if (run.objective, run.solve_seconds) != (None, None):
            raise AssertionError(f"expected no objective and no solve time, found {run}")

    def confirm_no_failure(self) -> None:
        outcome = self._read_ended_view().latest_attempt.outcome
        if outcome is None or outcome.is_failure:
            raise AssertionError(f"expected no failure, found {outcome}")

    def confirm_second_is_first(self) -> None:
        first, second = self._get_run_id(0), self._get_run_id(1)
        if second != first:
            raise AssertionError(
                f"expected the second submission to be run {first}, found {second}"
            )

    def confirm_second_is_new(self) -> None:
        self._wait_until_every_run_ended()
        first, second = self._get_run_id(0), self._get_run_id(1)
        if second == first:
            raise AssertionError(
                f"expected the second submission to be a run of its own, found {first} twice"
            )

    def _get_run_id(self, position: int) -> str:
        if position >= len(self._runs):
            raise AssertionError(
                f"expected run {position + 1} of the scenario, found {len(self._runs)} runs"
            )
        return self._runs[position].run_id

    def confirm_solve_params(self, params: Mapping[str, JsonValue]) -> None:
        found = self._read_ended_view().run.solve_params
        if found != params:
            raise AssertionError(f"expected the run to keep solve params {params}, found {found}")

    def confirm_solve_params_refused(self, params: Sequence[str]) -> None:
        if not isinstance(self._refusal, InvalidSolveParamsError):
            raise AssertionError(
                f"expected the solve params refused at {list(params)}, found {self._refusal!r}"
            )
        found = [failure.param for failure in self._refusal.failures]
        if found != list(params):
            raise AssertionError(f"expected the refusal to locate {list(params)}, found {found}")

    def confirm_output_reported(self, component_type: str, component: str, attribute: str) -> None:
        _read_series(self._get_solved(), component_type, component, attribute)

    def confirm_no_output(self, component_type: str, attribute: str) -> None:
        solved = self._get_solved()
        reporting = [
            component.name
            for component in solved.list_components(component_type)
            if getattr(component, attribute, None) is not None
        ]
        if reporting:
            raise AssertionError(
                f"expected no {component_type} to report {attribute!r}, found {reporting}"
            )

    def confirm_second_solved_version_first_saved(self) -> None:
        first, second = (self._read_ended_record(position) for position in (0, 1))
        solved = (
            second.input.network.version_id
            if isinstance(second.input, StoredVersionInput)
            else None
        )
        if solved is None or solved != first.output_version_id:
            raise AssertionError(
                f"expected the second run to solve version {first.output_version_id!r}, "
                f"found {second.input}"
            )

    def confirm_each_run_saved_own_results(self) -> None:
        project = self._get_project()
        saved = []
        for position, run in enumerate(self._runs):
            version_id = self._read_ended_record(position).output_version_id
            if version_id is None:
                raise AssertionError(f"expected run {run.run_id!r} to save a version, found none")
            version = project.get_network(self._network, version_id=version_id)
            info = version.version_info
            author = None if info is None else info.authoring_run_id
            if author != run.run_id or not version.has_results():
                raise AssertionError(
                    f"expected version {version_id!r} to hold the results of run "
                    f"{run.run_id!r}, found author {author!r}"
                )
            saved.append(version_id)
        if len(set(saved)) != len(saved):
            raise AssertionError(f"expected each run to save a version of its own, found {saved}")

    def _read_ended_record(self, position: int) -> Run:
        run = self._runs[position] if position < len(self._runs) else None
        if run is None:
            raise AssertionError(
                f"expected run {position + 1} of the scenario, found {len(self._runs)} runs"
            )
        wait_until(partial(_has_ended, run), f"the run {run.run_id!r}")
        return run.runner.get_run(run.run_id)

    def _wait_until_every_run_ended(self) -> None:
        for run in self._runs:
            wait_until(partial(_has_ended, run), f"the run {run.run_id!r}")

    def _read_view(self) -> RunView:
        run = self._run
        if run is None:
            raise AssertionError(f"expected a run of the network, found {self._refusal!r}")
        return run.runner.get_run_view(run.run_id)

    def _read_ended_view(self) -> RunView:
        self._get_run()
        return self._read_view()

    def solve_with_unsaved_component(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        component: tuple[str, str, Mapping[str, object]],
    ) -> None:
        self._send_run(project, network, params, component)

    def confirm_no_new_version(self) -> None:
        found = len(self._get_project().list_versions(self._network))
        if found != self._versions_before:
            raise AssertionError(f"expected {self._versions_before} versions still, found {found}")

    def _send_run(
        self,
        project: str,
        network: str,
        params: Mapping[str, JsonValue],
        component: tuple[str, str, Mapping[str, object]] | None,
        method: str | None = None,
        idempotency_key: str | None = None,
    ) -> None:
        self._run = None
        self._run_instruction = None
        self._refusal = None
        self._submitted = None
        self._network = network
        try:
            self._project = self._find_project(project)
            record = self._project.get_network_record(network)
        except (ProjectNotFoundError, NetworkNotFoundError) as refusal:
            self._refusal = refusal
            return
        self._submitted = NetworkRef(
            project=project, name=network, version_id=record.version.version_id
        )
        self._versions_before = len(self._project.list_versions(network))
        held = self._project.get_network(network)
        if component is not None:
            component_type, name, attributes = component
            held.add_component(component_type, name, **attributes)
        write_next_run_instruction(self._solver_harness, self._instruction)
        try:
            self._run = held.solve(
                method=method, params=dict(params), idempotency_key=idempotency_key
            )
            self._runs.append(self._run)
        except _SOLVE_REFUSALS as refusal:
            self._refusal = refusal
        finally:
            if self._run is None:
                write_next_run_instruction(self._solver_harness, None)
        if self._run is not None:
            self._run_instruction, self._instruction = self._instruction, None

    def _find_project(self, project: str) -> Project:
        return Project.get(project)

    def _is_run_claimed(self, run_id: str) -> bool:
        return is_run_instruction_claimed(self._solver_harness, run_id)

    def cancel(self) -> None:
        run = self._run
        if run is None:
            raise AssertionError(f"expected a run of the network, found {self._refusal!r}")
        if isinstance(self._run_instruction, SolveUntilCancelled):
            wait_until(
                lambda: self._is_run_claimed(run.run_id),
                f"the solver to start the run {run.run_id!r}",
            )
        try:
            run.cancel()
        except (RunFinishedError, RunWritingResultsError) as refusal:
            self._cancels.append(refusal)
            self._cancel_refusal = refusal
            return
        self._cancels.append(None)
        self._cancel_refusal = None

    def confirm_succeeded(self) -> None:
        run = self._get_run()
        status = run.get_status()
        if status is not JobStatus.SUCCEEDED:
            raise AssertionError(
                f"expected the run to succeed, found {status}: {run.find_outcome()}"
            )

    def confirm_cancelled(self) -> None:
        run = self._get_run()
        status = run.get_status()
        if status is not JobStatus.CANCELLED:
            raise AssertionError(
                f"expected the run to be cancelled, found {status}: {run.find_outcome()}"
            )

    def confirm_objective_matches_reference(self, objective: float) -> None:
        found = self._get_run().get_result().attribute(OBJECTIVE)
        if not math.isclose(found, objective, rel_tol=TOLERANCE):
            raise AssertionError(f"expected the objective {objective!r}, found {found!r}")

    def confirm_constraint_binding(self, name: str) -> None:
        held = {result.name: result for result in self._get_run().get_result().constraints}
        found = held.get(name)
        if found is None or found.binding is not True:
            raise AssertionError(f"expected the constraint {name!r} binding, found {found}")

    def confirm_constraint_not_binding(self, name: str) -> None:
        constraint_results.confirm_not_binding(self._find_constraint(name))

    def confirm_constraint_dual(self, name: str) -> None:
        constraint_results.confirm_dual(self._find_constraint(name))

    def confirm_constraint_value(self, name: str, value: float, slack: float) -> None:
        constraint_results.confirm_value(self._find_constraint(name), value, slack)

    def confirm_constraint_slack_below(self, name: str, bound: float) -> None:
        constraint_results.confirm_slack_below(self._find_constraint(name), bound)

    def confirm_constraint_value_in_each_snapshot(
        self, name: str, value: float, slack: float, snapshots: int
    ) -> None:
        constraint_results.confirm_value_in_each_snapshot(
            self._find_constraint(name), value, slack, snapshots
        )

    def confirm_constraint_binding_in(self, name: str, binding: int, snapshots: int) -> None:
        constraint_results.confirm_binding_in(self._find_constraint(name), binding, snapshots)

    def confirm_constraint_without_cells(self, name: str) -> None:
        constraint_results.confirm_without_cells(self._find_constraint(name))

    def confirm_constraints(self, constraints: Sequence[ConstraintNumbers]) -> None:
        held = self._get_run().get_result().constraints
        constraint_results.confirm_numbers(
            [result.model_dump(mode="json") for result in held], constraints
        )

    def confirm_global_constraints(self, constraints: Sequence[GlobalConstraintNumbers]) -> None:
        held = self._get_run().get_result().global_constraints
        constraint_results.confirm_numbers(
            [result.model_dump(mode="json") for result in held], constraints
        )

    def confirm_constraint_cells(
        self, name: str, dimensions: tuple[CellDimension, ...], rows: Mapping[str, ConstraintRow]
    ) -> None:
        constraint_results.confirm_cells(self._find_constraint(name), dimensions, rows)

    def confirm_saved_version_invalid(self) -> None:
        run = self._get_run()
        version_id = run.runner.get_run(run.run_id).output_version_id
        if version_id is None:
            raise AssertionError(f"expected run {run.run_id!r} to save a version, found none")
        saved = self._get_project().get_network_record(self._network, version_id=version_id)
        if saved.version.status is not NetworkStatus.INVALID or saved.metadata:
            raise AssertionError(
                f"expected the version the run saved to be invalid, with no metadata, found "
                f"{saved.version.status} with {saved.metadata}"
            )

    def confirm_network_output(self, attribute: str) -> None:
        saved, _ = self._read_run_versions()
        record = self._get_project().get_network_record(self._network, version_id=saved)
        described = f"the whole network's {attribute!r}"
        confirm_number(described, record.metadata.get(attribute))
        confirm_number(f"{described} of the run", self._get_run().get_result().attribute(attribute))

    def confirm_no_component_added(self) -> None:
        saved, solved = self._read_run_versions()
        project = self._get_project()
        confirm_counts_kept(
            project.get_network_record(self._network, version_id=solved).component_counts,
            project.get_network_record(self._network, version_id=saved).component_counts,
        )

    def confirm_outputs_differ(
        self, component_type: str, name: str, first: str, second: str
    ) -> None:
        solved = self._get_solved()
        confirm_differ(
            f"{first!r} and {second!r} of {component_type} {name!r}",
            _read_series(solved, component_type, name, first),
            _read_series(solved, component_type, name, second),
        )

    def confirm_output_nodes(self, component_type: str, name: str, nodes: frozenset[str]) -> None:
        held = self._get_run().get_result().result_parameters
        outputs = held.get(ComponentKey(name=name, component_type=component_type), ())
        attributes = [parameter.attribute for parameter in outputs]
        confirm_node_labels(f"{component_type} {name!r}", attributes, nodes)

    def confirm_output_exceeds(
        self, component_type: str, name: str, attribute: str, floor: float
    ) -> None:
        confirm_exceeds(
            f"{attribute!r} of {component_type} {name!r}",
            _read_series(self._get_solved(), component_type, name, attribute),
            floor,
        )

    def _find_constraint(self, name: str) -> constraint_results.ConstraintResult:
        """In the shape the results route answers, so both drivers check one shape."""
        held = self._get_run().get_result().constraints
        return constraint_results.find_constraint(
            [result.model_dump(mode="json") for result in held], name
        )

    def confirm_prices_match_reference(self, prices: Mapping[str, Sequence[float]]) -> None:
        solved = self._get_solved()
        for bus, expected in prices.items():
            found = _read_series(solved, "Bus", bus, "marginal_price")
            confirm_values(f"bus {bus!r} priced", found, expected)

    def confirm_output(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        found = _read_series(self._get_solved(), component_type, component, attribute)
        confirm_values(f"{attribute} of {component_type} {component!r}", found, values)

    def confirm_measure(
        self, measure: str, component_type: str, component: str, values: Sequence[float]
    ) -> None:
        found, _ = self._read_measure(measure, component_type, component)
        confirm_values(f"{measure} of {component_type} {component!r}", found, values)

    def confirm_measure_sums_to_total(
        self, measure: str, component_type: str, component: str
    ) -> None:
        found, total = self._read_measure(measure, component_type, component)
        confirm_sums_to_total(f"{measure} of {component_type} {component!r}", found, total)

    def confirm_measure_groups(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], float],
    ) -> None:
        table = self._query_groups(measure, filters, group_by, over_time=False)
        confirm_groups(
            f"{measure} by {list(group_by)}",
            {held.group: [held.total] for held in table.groups},
            {group: [total] for group, total in groups.items()},
        )

    def confirm_measure_groups_over_time(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], Sequence[float]],
    ) -> None:
        table = self._query_groups(measure, filters, group_by, over_time=True)
        confirm_groups(
            f"{measure} by {list(group_by)} at each snapshot",
            {held.group: list(held.values or ()) for held in table.groups},
            groups,
        )

    def confirm_measure_not_over_time(self, measure: str) -> None:
        table = self._query_groups(measure, {}, (), over_time=True)
        confirm_no_values_per_snapshot(measure, {held.group: held.values for held in table.groups})

    def confirm_results_name_run(self) -> None:
        expected = self._get_run().run_id
        if self._project is None:
            raise AssertionError("expected a run of a network, found none")
        record = self._project.get_network_record(self._network)
        found = record.metadata.get(RESULTS_RUN_ID)
        if found != expected:
            raise AssertionError(f"expected the network to name run {expected!r}, found {found!r}")

    def _query_groups(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        *,
        over_time: bool,
    ) -> RunValueTable:
        if self._project is None:
            raise AssertionError("expected a solved network, found none")
        query = RunValuesQuery(
            names=frozenset({measure}),
            filters={key: frozenset({value}) for key, value in filters.items()},
            group_by=tuple(group_by),
            is_over_time=over_time,
        )
        return self._project.read_run_values(
            self._network, query, version_id=self._get_solved().version
        )

    def confirm_derived_value_matches(self, expression: str, values: Sequence[float]) -> None:
        confirm_values(repr(expression), self._calculate_derived_value(expression), values)

    def confirm_derived_value_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        _, total = self._read_measure(measure, component_type, component)
        confirm_values(repr(expression), self._calculate_derived_value(expression), [total])

    def confirm_derived_value_total_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        _, total = self._read_measure(measure, component_type, component)
        (found,) = self._get_one_row(expression).calculate_totals()
        if found is None:
            raise AssertionError(f"expected {expression!r} to have a total, found none")
        confirm_values(f"the total of {expression!r}", [found], [total])

    def calculate_derived_values(self, drafts: Sequence[DerivedValueEntry] | None = None) -> None:
        self._clear_calculation()
        run = self._get_run()
        key, version = run.runner.get_authored_version(run.run_id)
        project = Project.get(key.project)
        held = (
            project.get_network_record(key.name).derived_values
            if drafts is None
            else [_build_derived_value(draft) for draft in drafts]
        )
        self._calculation = project.calculate_derived_values(
            key.name, version_id=version, derived_values=held
        )

    def calculate_results_derived_values(self, project: str, network: str) -> None:
        self._clear_calculation()
        self._calculated_network = (project, network)
        try:
            self._calculation = self._find_project(project).calculate_derived_values(network)
        except NetworkNotSolvedError as refusal:
            self._calculation_refusal = refusal

    def _clear_calculation(self) -> None:
        self._calculation = None
        self._calculation_refusal = None

    def _get_calculation(self) -> DerivedValueResults:
        if self._calculation is None:
            raise AssertionError(
                f"expected derived values worked out, found {self._calculation_refusal!r}"
            )
        return self._calculation

    def _list_calculated(self) -> list[CalculatedValue]:
        return [_describe_calculated(result) for result in self._get_calculation().results]

    def confirm_calculated_cells(self, name: str, cells: DerivedValueCells) -> None:
        confirm_cells(find_calculated(self._list_calculated(), name), cells)

    def confirm_calculated_total(self, name: str, total: float) -> None:
        confirm_total(find_calculated(self._list_calculated(), name), total)

    def confirm_calculated_unit(self, name: str, unit: str) -> None:
        found = find_calculated(self._list_calculated(), name).unit
        if found != unit:
            raise AssertionError(f"expected {name!r} in {unit!r}, found {found!r}")

    def confirm_calculated_is_output(
        self, name: str, component: str, output: tuple[str, str, str]
    ) -> None:
        component_type, held_by, attribute = output
        held = self._get_solved().find_component(component_type, held_by)
        value = None if held is None else held.find_value(attribute)
        if not isinstance(value, int | float):
            raise AssertionError(f"expected {output} to hold one number, found {value!r}")
        confirm_row_total(find_calculated(self._list_calculated(), name), component, value)

    def confirm_calculated_is_objective(self, name: str) -> None:
        objective = self._get_run().get_result().attribute(OBJECTIVE)
        confirm_only_row_total(find_calculated(self._list_calculated(), name), None, objective)

    def confirm_measure_group_names(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: str,
        groups: Sequence[str],
        *,
        over_time: bool,
    ) -> None:
        table = self._query_groups(measure, filters, [group_by], over_time=over_time)
        found = sorted(str(group) for (group,) in (held.group for held in table.groups))
        if found != sorted(groups):
            raise AssertionError(
                f"expected {measure} by {group_by} to have groups {sorted(groups)}, found {found}"
            )

    def confirm_calculated_problem(self, name: str, problem: ExpressionProblem) -> None:
        confirm_problem(find_calculated(self._list_calculated(), name), problem)

    def confirm_calculated_names(self, names: Sequence[str]) -> None:
        found = [held.name for held in self._list_calculated()]
        if found != list(names):
            raise AssertionError(f"expected derived values {list(names)}, found {found}")

    def confirm_calculated_snapshots(self, snapshots: Sequence[str]) -> None:
        found = list(self._get_calculation().record.timesteps)
        if found != list(snapshots):
            raise AssertionError(f"expected the snapshots {list(snapshots)}, found {found}")

    def confirm_calculated_at_current_version(self) -> None:
        project, network = self._calculated_network
        current = Project.get(project).get_network_record(network).version.version_id
        found = self._get_calculation().record.version.version_id
        if found != current:
            raise AssertionError(f"expected the current version {current!r}, found {found!r}")

    def confirm_calculation_refused_as_unsolved(self) -> None:
        if not isinstance(self._calculation_refusal, NetworkNotSolvedError):
            raise AssertionError(
                f"expected a NetworkNotSolvedError, found {self._calculation_refusal!r} "
                f"and the answer {self._calculation}"
            )

    def confirm_derived_value_refused(self, expression: str, reason: str) -> None:
        result = self._calculate_derived_result(expression)
        if result.problem is None or reason not in result.problem.message:
            raise AssertionError(
                f"expected {expression!r} refused because it {reason}, found the cells "
                f"{result.cells} and the problem {result.problem}"
            )

    def confirm_share(
        self,
        supply: Sequence[SeriesKey],
        demand: Sequence[SeriesKey],
        weights: Sequence[float],
        share: float,
    ) -> None:
        confirm_share(self._read_outputs(supply), self._read_outputs(demand), weights, share)

    def confirm_not_share(
        self,
        supply: Sequence[SeriesKey],
        demand: Sequence[SeriesKey],
        weights: Sequence[float],
        share: float,
    ) -> None:
        confirm_not_share(self._read_outputs(supply), self._read_outputs(demand), weights, share)

    def confirm_idle_snapshots(self, generator: str, count: int) -> None:
        output = _read_series(self._get_solved(), "Generator", generator, "p")
        confirm_idle_snapshots(generator, output, count)

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        solved = self._get_solved()
        confirm_delay(
            link,
            _read_series(solved, "Link", link, "p0"),
            _read_series(solved, "Link", link, "p1"),
            snapshots,
        )

    def confirm_solve_refused(self, location: str, label: str) -> None:
        if self._refusal is None:
            run = self._get_run()
            raise AssertionError(
                f"expected the solve to be refused at {location}, found run {run.run_id} "
                f"{run.get_status()}: {run.find_outcome()}"
            )
        if not isinstance(
            self._refusal, InvalidSnapshotWeightingsError | InvalidNetworkValuesError
        ):
            raise AssertionError(
                f"expected the solve refused at {location}, found {self._refusal!r}"
            )
        problems = self._refusal.problems
        if not any(
            problem.location == location and label in problem.message for problem in problems
        ):
            raise AssertionError(
                f"expected a problem at {location} naming {label!r}, found {problems}"
            )

    def _get_run(self) -> SolveRun:
        """Waits until the run ends, whatever its outcome."""
        run = self._run
        if run is None:
            raise AssertionError(f"expected a run of the network, found {self._refusal!r}")
        wait_until(lambda: run.find_outcome() is not None, f"the run of {self._network!r}")
        return run

    def _read_measure(
        self, measure: str, component_type: str, component: str
    ) -> tuple[list[float], float]:
        """Each snapshot's value and the total."""
        if self._project is None:
            raise AssertionError("expected a solved network, found none")
        query = RunValuesQuery(
            names=frozenset({measure}),
            filters={
                COMPONENT_TYPE_KEY: frozenset({component_type}),
                COMPONENT_KEY: frozenset({component}),
            },
            is_over_time=True,
        )
        table = self._project.read_run_values(
            self._network, query, version_id=self._get_solved().version
        )
        groups = table.groups
        values = groups[0].values if len(groups) == 1 else None
        found = [value for value in values or () if value is not None]
        if values is None or len(found) != len(values):
            raise AssertionError(
                f"expected {measure} of {component_type} {component!r} in every snapshot, "
                f"found {groups}"
            )
        return found, groups[0].total

    def _calculate_derived_value(self, expression: str) -> list[float]:
        cells = self._get_one_row(expression)
        if not cells.is_held.all():
            raise AssertionError(f"expected {expression!r} to hold every value, found {cells}")
        return [float(value) for value in cells.values[0]]

    def _get_one_row(self, expression: str) -> Cells:
        result = self._calculate_derived_result(expression)
        cells = result.cells
        if cells is None or len(cells.values) != 1:
            raise AssertionError(
                f"expected {expression!r} to hold one row of values, found {cells} "
                f"with the problem {result.problem}"
            )
        return cells

    def _calculate_derived_result(self, expression: str) -> DerivedValueResult:
        if self._project is None:
            raise AssertionError("expected a solved network, found none")
        results = self._project.calculate_derived_values(
            self._network,
            version_id=self._get_solved().version,
            derived_values=[DerivedValue(name="checked", expression=expression)],
        )
        (result,) = results.results
        return result

    def _read_outputs(self, keys: Sequence[SeriesKey]) -> list[list[float]]:
        solved = self._get_solved()
        return [_read_series(solved, *key) for key in keys]

    def _get_solved(self) -> Network:
        if self._project is None:
            raise AssertionError("expected a solved network, found none")
        return self._project.get_results(self._network, run_id=self._get_run().run_id)

    def confirm_cancel_refused(self, reason: CancelRefusal) -> None:
        expected = _CANCEL_REFUSALS[reason]
        if not isinstance(self._cancel_refusal, expected):
            raise AssertionError(
                f"expected the cancel refused with a {expected.__name__}, found "
                f"{self._cancel_refusal!r}"
            )

    def confirm_every_cancel_accepted(self) -> None:
        if not self._cancels:
            raise AssertionError("expected a cancel of the run, found none")
        refused = [refusal for refusal in self._cancels if refusal is not None]
        if refused:
            raise AssertionError(f"expected every cancel accepted, found refusals {refused!r}")

    def confirm_results_readable(self) -> None:
        self._get_run().get_result()

    def confirm_every_run_succeeded(self) -> None:
        self._wait_until_every_run_ended()
        statuses = {run.run_id: run.get_status() for run in self._runs}
        if not statuses or any(status is not JobStatus.SUCCEEDED for status in statuses.values()):
            raise AssertionError(f"expected every run to succeed, found {statuses}")

    def confirm_log_lines(self, source: str, text: str, count: int | None) -> None:
        run = self._get_run()
        lines = run.runner.runs.read_log(run.run_id, limit=_WHOLE_LOG).lines
        confirm_log_read_whole(len(lines), _WHOLE_LOG)
        from_source = [line.text for line in lines if line.source is LogSource(source)]
        confirm_log_line_count(source, text, count, from_source)

    def confirm_warnings(self, warnings: Sequence[tuple[str, str]]) -> None:
        found = [
            (str(warning.type), warning.detail) for warning in self._read_ended_view().run.warnings
        ]
        if found != list(warnings):
            raise AssertionError(f"expected the run to warn of {list(warnings)}, found {found}")

    def confirm_method_available(self, project: str, network: str, method: str) -> None:
        found = self._find_method_availability(project, network, method)
        if not found.is_available:
            raise AssertionError(f"expected method {method!r} to run, found {found}")

    def confirm_method_unavailable(
        self, project: str, network: str, method: str, precondition: str
    ) -> None:
        found = self._find_method_availability(project, network, method)
        if found.reason is not MethodPrecondition(precondition):
            raise AssertionError(
                f"expected method {method!r} not to run, for {precondition!r}, found {found}"
            )

    def _find_method_availability(
        self, project: str, network: str, method: str
    ) -> MethodAvailability:
        held = self._find_project(project).get_network(network).list_method_availability()
        matching = [availability for availability in held if availability.method == method]
        if len(matching) != 1:
            raise AssertionError(f"expected the network to list method {method!r}, found {held}")
        return matching[0]

    def cancel_first(self) -> None:
        self._get_first_run().cancel()

    def wait_until_solving(self) -> None:
        run = self._run
        if run is None:
            raise AssertionError(f"expected a run of the network, found {self._refusal!r}")

        def is_solving() -> bool:
            if run.find_outcome() is not None:
                raise AssertionError(
                    f"expected the run to start solving, found {run.find_outcome()}"
                )
            return run.get_status() is JobStatus.RUNNING and not is_next_run_instructed(
                self._solver_harness
            )

        wait_until(is_solving, f"the run of {self._network!r} to start solving")

    def confirm_first_cancelled(self) -> None:
        run = self._get_first_run()
        wait_until(lambda: run.find_outcome() is not None, f"the first run of {self._network!r}")
        status = run.get_status()
        if status is not JobStatus.CANCELLED:
            raise AssertionError(
                f"expected the first run to be cancelled, found {status}: {run.find_outcome()}"
            )

    def confirm_found_only_the_saved_version(self, finding: VersionFinding) -> None:
        saved, solved = self._read_run_versions()
        project = self._get_project()
        if finding == "solved":
            versions = project.list_versions(self._network, solved=True)
        elif finding == "succeeded":
            versions = project.list_versions(self._network, status=NetworkStatus.SUCCEEDED)
        elif finding == "by run":
            versions = project.list_versions(self._network, run_id=self._get_run().run_id)
        else:
            versions = project.list_versions(self._network, parent_version_id=solved)
        found = [version.version_id for version in versions]
        if found != [saved]:
            raise AssertionError(
                f"expected the versions found {finding} to be only {saved}, found {found}"
            )

    def confirm_unsolved_versions_name_no_run(self) -> None:
        saved, _ = self._read_run_versions()
        project = self._get_project()
        expected = [
            version.version_id
            for version in project.list_versions(self._network)
            if version.version_id != saved
        ]
        unsolved = project.list_versions(self._network, solved=False)
        found = [version.version_id for version in unsolved]
        if found != expected or any(version.authoring_run_id for version in unsolved):
            raise AssertionError(
                f"expected the unsolved versions {expected}, none naming a run, found {unsolved}"
            )

    def confirm_no_failed_solved_version(self) -> None:
        found = self._get_project().list_versions(
            self._network, solved=True, status=NetworkStatus.FAILED
        )
        if found:
            raise AssertionError(f"expected no solved version that failed, found {found}")

    def confirm_no_solved_version(self) -> None:
        found = self._get_project().list_versions(self._network, solved=True)
        if found:
            raise AssertionError(f"expected no solved version, found {found}")

    def confirm_listed_as_updated_by_run(self) -> None:
        saved, _ = self._read_run_versions()
        project = self._get_project()
        (version,) = [
            held for held in project.list_versions(self._network) if held.version_id == saved
        ]
        listed = find_network_summary(project.name, self._network)
        if listed.updated_at != version.created_at:
            raise AssertionError(
                f"expected the network listed as last updated at {version.created_at}, found "
                f"{listed.updated_at}"
            )

    def confirm_runs_listed(self, project: str, network: str | None, runs: Sequence[int]) -> None:
        raise NotImplementedError("the library lists no runs")

    def _get_first_run(self) -> SolveRun:
        if not self._runs:
            raise AssertionError("expected a run of the network, found none")
        return self._runs[0]

    def _get_project(self) -> Project:
        if self._project is None:
            raise AssertionError("expected a solved network, found none")
        return self._project

    def _read_run_versions(self) -> tuple[VersionId, VersionId]:
        """The version the run saved, and the version it solved."""
        run = self._get_run()
        record = run.runner.get_run(run.run_id)
        if record.output_version_id is None or not isinstance(record.input, StoredVersionInput):
            raise AssertionError(
                f"expected the run to solve a stored version and save one, found {record}"
            )
        solved = record.input.network.version_id
        if solved is None:
            raise AssertionError(f"expected the run to name the version it solved, found {record}")
        return record.output_version_id, solved


def _has_ended(run: SolveRun) -> bool:
    return run.find_outcome() is not None


def _read_series(network: Network, component_type: str, name: str, attribute: str) -> list[float]:
    component = network.find_component(component_type, name)
    values = None if component is None else getattr(component, attribute, None)
    if values is None and component is not None:
        # A solve writes an output the model declares no field for, such as p_nom_opt, as a
        # parameter.
        parameter = component.find_parameter(attribute)
        values = None if parameter is None else parameter.values
    if values is None:
        raise AssertionError(f"expected {component_type} {name!r} to report {attribute!r}")
    return [float(value) for value in np.atleast_1d(np.asarray(values, dtype=float))]


def _build_derived_value(draft: DerivedValueEntry) -> DerivedValue:
    return DerivedValue(
        name=draft.name,
        expression=draft.expression,
        unit=draft.unit,
        description=draft.description,
    )


def _describe_calculated(result: DerivedValueResult) -> CalculatedValue:
    held = result.derived_value
    problem = result.problem
    return describe_calculated(held.name, held.unit, result.cells, problem)
