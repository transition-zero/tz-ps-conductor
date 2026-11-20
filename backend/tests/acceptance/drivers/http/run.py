from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from datetime import datetime
from typing import TYPE_CHECKING, Any

import httpx
from pydantic import JsonValue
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
from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.http.network import parse_calculated
from tests.acceptance.drivers.interfaces import (
    CancelRefusal,
    ExpressionProblem,
    ResultsRefusal,
    SubmissionRefusal,
)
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

if TYPE_CHECKING:
    from pathlib import Path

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

_RUN_ENDED = {"succeeded", "failed", "cancelled"}
_PROBLEM_JSON = "application/problem+json"
_REFUSED_WEIGHTING = "/problems/invalid-snapshot-weightings"
_REFUSED_DERIVED_VALUES = "/problems/invalid-derived-values"
_NOT_SOLVED = "/problems/network-not-solved"
_REFUSED_SOLVE_PARAMS = "/problems/invalid-solve-params"
_SUBMISSION_REFUSALS: Mapping[SubmissionRefusal, tuple[int, str]] = {
    "unknown method": (httpx.codes.UNPROCESSABLE_ENTITY, "/problems/unknown-method"),
    "no project": (httpx.codes.NOT_FOUND, "/problems/project-not-found"),
    "no network": (httpx.codes.NOT_FOUND, "/problems/network-not-found"),
    "key used": (httpx.codes.CONFLICT, "/problems/idempotency-conflict"),
    "no results": (httpx.codes.CONFLICT, "/problems/method-not-applicable"),
}
_UNMET_PRECONDITIONS: Mapping[SubmissionRefusal, str] = {"no results": "has_results"}
_RESULTS_REFUSALS: Mapping[ResultsRefusal, str] = {
    "not succeeded": "/problems/run-unfinished",
    "inputs changed": "/problems/run-wrote-no-results",
    "cancelled": "/problems/run-cancelled",
}
_CANCEL_REFUSALS: Mapping[CancelRefusal, str] = {"finished": "/problems/run-finished"}
_WHOLE_LOG = 10_000


class HttpRunDriver(HttpDriver):
    def __init__(self, base_url: str, solver_harness: Path) -> None:
        super().__init__(base_url)
        self._solver_harness = solver_harness
        self._instruction: Instruction | None = None
        self._run_instruction: Instruction | None = None
        self._run_path: str | None = None
        self._run: dict[str, Any] | None = None
        self._refusal: httpx.Response | None = None
        self._results: dict[str, Any] | None = None
        self._network_path = ""
        self._run_ids: list[str] = []
        self._submitted: dict[str, Any] | None = None
        self._cancel_refusal: httpx.Response | None = None
        self._cancels: list[httpx.Response] = []
        self._calculation: dict[str, Any] | None = None
        self._calculation_refusal: httpx.Response | None = None
        self._calculated_network = ""

    def has_solver_reporting(self, outputs: Mapping[SeriesKey, Sequence[float]]) -> None:
        self._instruction = build_report(outputs)

    def has_solver_solving_until_cancelled(self) -> None:
        self._instruction = SolveUntilCancelled()

    def solve(
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        self._send_run(project, network, framework, params)
        if self._run_path is not None:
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
        self._send_run(project, network, framework, params, method, idempotency_key)

    def _send_run(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        method: str | None = None,
        idempotency_key: str | None = None,
    ) -> None:
        self._run_path = None
        self._run_instruction = None
        self._run = None
        self._results = None
        self._refusal = None
        self._framework = framework
        self._network_path = f"/projects/{project}/networks/{network}"
        self._submitted = self._read_submitted_network(project, network)
        body: dict[str, JsonValue] = {"solve_params": dict(params)}
        if method is not None:
            body["method"] = method
        headers = {} if idempotency_key is None else {"Idempotency-Key": idempotency_key}
        write_next_run_instruction(self._solver_harness, self._instruction)
        try:
            response = self._send(
                "POST",
                f"/projects/{project}/networks/{network}/runs",
                json=body,
                headers=headers,
            )
            if response.headers.get("content-type") == _PROBLEM_JSON:
                self._refusal = response
            else:
                expect(response, httpx.codes.ACCEPTED)
                self._run_ids.append(response.json()["id"])
                self._run_path = f"/runs/{self._run_ids[-1]}"
        finally:
            if self._run_path is None:
                write_next_run_instruction(self._solver_harness, None)
        if self._run_path is not None:
            self._run_instruction, self._instruction = self._instruction, None

    def _read_submitted_network(self, project: str, network: str) -> dict[str, Any] | None:
        """The network as the run should name it, or None where the network is absent."""
        response = self._send("GET", f"/projects/{project}/networks/{network}")
        if response.status_code == httpx.codes.NOT_FOUND:
            return None
        expect(response, httpx.codes.OK)
        held = response.json()
        return {"project": project, "name": network, "version_id": held["version_id"]}

    def confirm_names_submitted_version(self) -> None:
        self._wait_until_every_run_ended()
        found = self._get_run()["network"]
        if found != self._submitted:
            raise AssertionError(f"expected the run to name {self._submitted}, found {found}")

    def confirm_method(self, method: str) -> None:
        self._wait_until_every_run_ended()
        found = self._get_run()["method"]
        if found != method:
            raise AssertionError(
                f"expected the run to solve with method {method!r}, found {found!r}"
            )

    def confirm_submission_refused(self, reason: SubmissionRefusal) -> None:
        self._wait_until_every_run_ended()
        expected_status, expected_type = _SUBMISSION_REFUSALS[reason]
        _confirm_problem(
            f"the submission refused as {reason}", self._refusal, expected_status, expected_type
        )
        unmet = _UNMET_PRECONDITIONS.get(reason)
        assert self._refusal is not None
        found = self._refusal.json().get("reason")
        if unmet is not None and found != unmet:
            raise AssertionError(
                f"expected the submission refused for precondition {unmet!r}, found {found!r}"
            )

    def confirm_results_refused(self, reason: ResultsRefusal) -> None:
        response = self._send("GET", f"{self._get_run_path()}/results")
        _confirm_problem(
            f"the results refused as {reason}",
            response,
            httpx.codes.CONFLICT,
            _RESULTS_REFUSALS[reason],
        )

    def confirm_failed(self, reason: str, detail: str | None = None) -> None:
        run = self._get_run()
        if run["status"] != "failed" or run["failure_reason"] != reason:
            raise AssertionError(f"expected the run to fail as {reason!r}, found {run}")
        if detail is not None and run["error"] != detail:
            raise AssertionError(f"expected the run's error {detail!r}, found {run['error']!r}")

    def confirm_times_in_order(self) -> None:
        run = self._get_run()
        times = [run[name] for name in ("submitted_at", "started_at", "finished_at")]
        if None in times:
            raise AssertionError(
                f"expected the run to be submitted, started and finished, found {run}"
            )
        parsed = [datetime.fromisoformat(time) for time in times]
        if parsed != sorted(parsed):
            raise AssertionError(f"expected the run's times in order, found {times}")

    def confirm_measurements(self, objective: float) -> None:
        run = self._get_run()
        found, seconds = run["objective"], run["solve_seconds"]
        if not isinstance(found, float | int) or not math.isclose(
            found, objective, rel_tol=TOLERANCE
        ):
            raise AssertionError(f"expected the objective {objective!r}, found {run}")
        if not isinstance(seconds, float | int) or seconds < 0:
            raise AssertionError(f"expected a solve time, found {run}")

    def confirm_no_measurements(self) -> None:
        run = self._get_run()
        if (run["objective"], run["solve_seconds"]) != (None, None):
            raise AssertionError(f"expected no objective and no solve time, found {run}")

    def confirm_no_failure(self) -> None:
        run = self._get_run()
        if (run["failure_reason"], run["error"]) != (None, None):
            raise AssertionError(f"expected no failure, found {run}")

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

    def confirm_solve_params(self, params: Mapping[str, JsonValue]) -> None:
        found = self._get_run()["solve_params"]
        if found != params:
            raise AssertionError(f"expected the run to keep solve params {params}, found {found}")

    def confirm_solve_params_refused(self, params: Sequence[str]) -> None:
        _confirm_problem(
            f"the solve params refused at {list(params)}",
            self._refusal,
            httpx.codes.UNPROCESSABLE_ENTITY,
            _REFUSED_SOLVE_PARAMS,
        )
        assert self._refusal is not None
        found = [error["location"] for error in self._refusal.json()["errors"]]
        expected = [f"body.solve_params.{param}" for param in params]
        if found != expected:
            raise AssertionError(f"expected the refusal to locate {expected}, found {found}")

    def confirm_output_reported(self, component_type: str, component: str, attribute: str) -> None:
        reported = self._read_outputs_of(component_type).get(attribute, {})
        if component not in reported:
            raise AssertionError(
                f"expected {component_type} {component!r} to report {attribute!r}, found "
                f"{attribute!r} for {sorted(reported)}"
            )

    def confirm_no_output(self, component_type: str, attribute: str) -> None:
        reported = self._read_outputs_of(component_type)
        if attribute in reported:
            raise AssertionError(
                f"expected no {component_type} to report {attribute!r}, found {reported[attribute]}"
            )

    def confirm_second_solved_version_first_saved(self) -> None:
        first, second = (self._read_ended_run(position) for position in (0, 1))
        if second["network"]["version_id"] != first["output_version_id"]:
            raise AssertionError(
                f"expected the second run to solve version {first['output_version_id']!r}, "
                f"found {second['network']}"
            )

    def confirm_each_run_saved_own_results(self) -> None:
        saved = []
        for position in range(len(self._run_ids)):
            run = self._read_ended_run(position)
            response = self._send(
                "GET",
                f"{self._network_path}/results",
                params={"version": run["output_version_id"]},
            )
            expect(response, httpx.codes.OK)
            author = response.json()["authoring_run_id"]
            if author != run["id"]:
                raise AssertionError(
                    f"expected version {run['output_version_id']!r} to name run "
                    f"{run['id']!r} as its author, found {author!r}"
                )
            saved.append(run["output_version_id"])
        if len(set(saved)) != len(saved):
            raise AssertionError(f"expected each run to save a version of its own, found {saved}")

    def _read_ended_run(self, position: int) -> dict[str, Any]:
        return self._wait_until_ended(f"/runs/{self._get_run_id(position)}")

    def _read_outputs_of(self, component_type: str) -> dict[str, Any]:
        outputs: dict[str, Any] = self._get_results()["outputs"]
        return dict(outputs.get(self._get_url_token(component_type), {}))

    def _wait_until_every_run_ended(self) -> None:
        for run_id in dict.fromkeys(self._run_ids):
            self._wait_until_ended(f"/runs/{run_id}")

    def solve_with_unsaved_component(
        self,
        project: str,
        network: str,
        framework: str,
        params: Mapping[str, JsonValue],
        component: tuple[str, str, Mapping[str, object]],
    ) -> None:
        raise NotImplementedError("the http driver has no network object to change before a solve")

    def confirm_no_new_version(self) -> None:
        raise NotImplementedError("the http driver has no network object to change before a solve")

    def cancel(self) -> None:
        path = self._get_run_path()
        if isinstance(self._run_instruction, SolveUntilCancelled):
            run_id = path.removeprefix("/runs/")
            wait_until(
                lambda: self._is_run_claimed(run_id),
                f"the solver to start the run {run_id!r}",
            )
        response = self._send("POST", f"{path}/cancel")
        self._cancels.append(response)
        if response.headers.get("content-type") == _PROBLEM_JSON:
            self._cancel_refusal = response
            return
        self._cancel_refusal = None
        expect(response, httpx.codes.ACCEPTED)

    def confirm_succeeded(self) -> None:
        run = self._get_run()
        if run["status"] != "succeeded":
            raise AssertionError(f"expected the run to succeed, found {run}")

    def confirm_cancelled(self) -> None:
        run = self._get_run()
        if run["status"] != "cancelled":
            raise AssertionError(f"expected the run to be cancelled, found {run}")

    def confirm_objective_matches_reference(self, objective: float) -> None:
        found = self._get_results()["objective"]
        if not math.isclose(found, objective, rel_tol=TOLERANCE):
            raise AssertionError(f"expected the objective {objective!r}, found {found!r}")

    def confirm_constraint_binding(self, name: str) -> None:
        held = {result["name"]: result for result in self._get_results()["constraints"]}
        found = held.get(name)
        if found is None or found["binding"] is not True:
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
        constraint_results.confirm_numbers(self._get_results()["constraints"], constraints)

    def confirm_global_constraints(self, constraints: Sequence[GlobalConstraintNumbers]) -> None:
        constraint_results.confirm_numbers(self._get_results()["global_constraints"], constraints)

    def confirm_constraint_cells(
        self, name: str, dimensions: tuple[CellDimension, ...], rows: Mapping[str, ConstraintRow]
    ) -> None:
        constraint_results.confirm_cells(self._find_constraint(name), dimensions, rows)

    def confirm_saved_version_invalid(self) -> None:
        run = self._get_run()
        version_id = run["output_version_id"]
        if version_id is None:
            raise AssertionError(f"expected run {run['id']!r} to save a version, found none")
        response = self._send("GET", self._network_path, params={"version": version_id})
        expect(response, httpx.codes.OK)
        saved = response.json()
        if (saved["status"], saved["metadata"]) != ("invalid", {}):
            raise AssertionError(
                f"expected the version the run saved to be invalid, with no metadata, found "
                f"{saved['status']!r} with {saved['metadata']}"
            )

    def confirm_network_output(self, attribute: str) -> None:
        saved = self._read_version(self._get_run()["output_version_id"])
        confirm_number(f"the whole network's {attribute!r}", saved["metadata"].get(attribute))

    def confirm_no_component_added(self) -> None:
        run = self._get_run()
        read = self._read_version(run["network"]["version_id"])
        saved = self._read_version(run["output_version_id"])
        confirm_counts_kept(read["component_counts"], saved["component_counts"])

    def confirm_outputs_differ(
        self, component_type: str, name: str, first: str, second: str
    ) -> None:
        confirm_differ(
            f"{first!r} and {second!r} of {component_type} {name!r}",
            self._read_series(component_type, name, first),
            self._read_series(component_type, name, second),
        )

    def confirm_output_nodes(self, component_type: str, name: str, nodes: frozenset[str]) -> None:
        outputs = self._get_results()["outputs"].get(self._get_url_token(component_type), {})
        attributes = [attribute for attribute, held in outputs.items() if name in held]
        confirm_node_labels(f"{component_type} {name!r}", attributes, nodes)

    def confirm_output_exceeds(
        self, component_type: str, name: str, attribute: str, floor: float
    ) -> None:
        confirm_exceeds(
            f"{attribute!r} of {component_type} {name!r}",
            self._read_series(component_type, name, attribute),
            floor,
        )

    def _read_version(self, version_id: str | None) -> dict[str, Any]:
        if version_id is None:
            raise AssertionError("expected the run to name a version, found none")
        response = self._send("GET", self._network_path, params={"version": version_id})
        expect(response, httpx.codes.OK)
        held: dict[str, Any] = response.json()
        return held

    def _find_constraint(self, name: str) -> constraint_results.ConstraintResult:
        return constraint_results.find_constraint(self._get_results()["constraints"], name)

    def confirm_prices_match_reference(self, prices: Mapping[str, Sequence[float]]) -> None:
        for bus, expected in prices.items():
            confirm_values(
                f"bus {bus!r} priced", self._read_series("Bus", bus, "marginal_price"), expected
            )

    def confirm_output(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        found = self._read_series(component_type, component, attribute)
        confirm_values(f"{attribute} of {component_type} {component!r}", found, values)

    def confirm_measure(
        self, measure: str, component_type: str, component: str, values: Sequence[float]
    ) -> None:
        found = self._query_measure(measure, component_type, component)["values"]
        confirm_values(f"{measure} of {component_type} {component!r}", found, values)

    def confirm_measure_sums_to_total(
        self, measure: str, component_type: str, component: str
    ) -> None:
        row = self._query_measure(measure, component_type, component)
        confirm_sums_to_total(
            f"{measure} of {component_type} {component!r}", row["values"], row["total"]
        )

    def confirm_measure_groups(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], float],
    ) -> None:
        rows = self._query_groups(measure, filters, group_by, over_time=False)
        confirm_groups(
            f"{measure} by {list(group_by)}",
            {group: [row["total"]] for group, row in rows.items()},
            {group: [total] for group, total in groups.items()},
        )

    def confirm_measure_groups_over_time(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        groups: Mapping[tuple[str, ...], Sequence[float]],
    ) -> None:
        rows = self._query_groups(measure, filters, group_by, over_time=True)
        confirm_groups(
            f"{measure} by {list(group_by)} at each snapshot",
            {group: row["values"] or [] for group, row in rows.items()},
            groups,
        )

    def confirm_measure_not_over_time(self, measure: str) -> None:
        rows = self._query_groups(measure, {}, (), over_time=True)
        confirm_no_values_per_snapshot(
            measure, {group: row["values"] for group, row in rows.items()}
        )

    def confirm_results_name_run(self) -> None:
        expected = self._get_run()["id"]
        response = self._send("GET", self._network_path)
        expect(response, httpx.codes.OK)
        found = response.json()["results_run_id"]
        if found != expected:
            raise AssertionError(f"expected the network to name run {expected!r}, found {found!r}")

    def _query_groups(
        self,
        measure: str,
        filters: Mapping[str, str],
        group_by: Sequence[str],
        *,
        over_time: bool,
    ) -> dict[tuple[str | None, ...], dict[str, Any]]:
        response = self._send(
            "POST",
            f"/runs/{self._get_run()['id']}/measures:query",
            json={
                "measures": [measure],
                "filters": {key: [value] for key, value in filters.items()},
                "group_by": list(group_by),
                "over_time": over_time,
            },
        )
        expect(response, httpx.codes.OK)
        (answered,) = response.json()["measures"]
        rows = {tuple(row["group"][key] for key in group_by): row for row in answered["rows"]}
        if len(rows) != len(answered["rows"]):
            raise AssertionError(
                f"expected {measure} to answer one row for each group, found {answered['rows']}"
            )
        return rows

    def confirm_derived_value_matches(self, expression: str, values: Sequence[float]) -> None:
        confirm_values(repr(expression), self._calculate_derived_value(expression), values)

    def confirm_derived_value_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        total = self._query_measure(measure, component_type, component)["total"]
        confirm_values(repr(expression), self._calculate_derived_value(expression), [total])

    def confirm_derived_value_total_is_measure_total(
        self, expression: str, measure: str, component_type: str, component: str
    ) -> None:
        total = self._query_measure(measure, component_type, component)["total"]
        (row,) = self._get_rows(expression)
        confirm_values(f"the total of {expression!r}", [row["total"]], [total])

    def calculate_derived_values(self, drafts: Sequence[DerivedValueEntry] | None = None) -> None:
        self._clear_calculation()
        path = f"/runs/{self._get_run()['id']}/derived-values"
        if drafts is None:
            response = self._send("GET", path)
        else:
            body = {"derived_values": [asdict(draft) for draft in drafts]}
            response = self._send("POST", f"{path}:calculate", json=body)
        self._keep_calculation(response)

    def calculate_results_derived_values(self, project: str, network: str) -> None:
        self._clear_calculation()
        self._calculated_network = f"/projects/{project}/networks/{network}"
        response = self._send("GET", f"{self._calculated_network}/results/derived-values")
        if response.status_code == httpx.codes.CONFLICT:
            self._calculation_refusal = response
            return
        self._keep_calculation(response)

    def _clear_calculation(self) -> None:
        self._calculation = None
        self._calculation_refusal = None

    def _keep_calculation(self, response: httpx.Response) -> None:
        expect(response, httpx.codes.OK)
        self._calculation = response.json()

    def _get_calculation(self) -> dict[str, Any]:
        if self._calculation is None:
            raise AssertionError(
                f"expected derived values worked out, found {self._calculation_refusal}"
            )
        return self._calculation

    def _list_calculated(self) -> list[CalculatedValue]:
        return [parse_calculated(held) for held in self._get_calculation()["derived_values"]]

    def confirm_calculated_cells(self, name: str, cells: DerivedValueCells) -> None:
        confirm_cells(find_calculated(self._list_calculated(), name), cells)

    def confirm_calculated_total(self, name: str, total: float) -> None:
        confirm_total(find_calculated(self._list_calculated(), name), total)

    def confirm_calculated_is_output(
        self, name: str, component: str, output: tuple[str, str, str]
    ) -> None:
        component_type, held_by, attribute = output
        outputs = self._get_results()["outputs"]
        value = outputs.get(self._get_url_token(component_type), {}).get(attribute, {}).get(held_by)
        if not isinstance(value, int | float):
            raise AssertionError(f"expected {output} to hold one number, found {value!r}")
        confirm_row_total(find_calculated(self._list_calculated(), name), component, value)

    def confirm_calculated_is_objective(self, name: str) -> None:
        objective = self._get_results()["objective"]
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
        rows = self._query_groups(measure, filters, [group_by], over_time=over_time)
        found = sorted(str(group) for (group,) in rows)
        if found != sorted(groups):
            raise AssertionError(
                f"expected {measure} by {group_by} to have groups {sorted(groups)}, found {found}"
            )

    def confirm_calculated_unit(self, name: str, unit: str) -> None:
        found = find_calculated(self._list_calculated(), name).unit
        if found != unit:
            raise AssertionError(f"expected {name!r} in {unit!r}, found {found!r}")

    def confirm_calculated_problem(self, name: str, problem: ExpressionProblem) -> None:
        confirm_problem(find_calculated(self._list_calculated(), name), problem)

    def confirm_calculated_names(self, names: Sequence[str]) -> None:
        found = [held.name for held in self._list_calculated()]
        if found != list(names):
            raise AssertionError(f"expected derived values {list(names)}, found {found}")

    def confirm_calculated_snapshots(self, snapshots: Sequence[str]) -> None:
        found = self._get_calculation()["timesteps"]
        if found != list(snapshots):
            raise AssertionError(f"expected the snapshots {list(snapshots)}, found {found}")

    def confirm_calculated_at_current_version(self) -> None:
        response = self._send("GET", self._calculated_network)
        expect(response, httpx.codes.OK)
        current = response.json()["version_id"]
        found = self._get_calculation()["version_id"]
        if found != current:
            raise AssertionError(f"expected the current version {current!r}, found {found!r}")

    def confirm_calculation_refused_as_unsolved(self) -> None:
        refusal = self._calculation_refusal
        if refusal is None:
            raise AssertionError(f"expected the derived values refused, found {self._calculation}")
        expect(refusal, httpx.codes.CONFLICT)
        found = refusal.json()["type"]
        if found != _NOT_SOLVED:
            raise AssertionError(f"expected the problem {_NOT_SOLVED!r}, found {found!r}")

    def confirm_derived_value_refused(self, expression: str, reason: str) -> None:
        """The network refuses to hold the derived value, as it checks it on the write."""
        response = self._write_derived_value(expression)
        media_type = response.headers.get("content-type")
        problem = response.json()
        if (
            response.status_code != httpx.codes.UNPROCESSABLE_ENTITY
            or media_type != _PROBLEM_JSON
            or problem.get("type") != _REFUSED_DERIVED_VALUES
        ):
            raise AssertionError(
                f"expected {expression!r} refused as a {_PROBLEM_JSON} {_REFUSED_DERIVED_VALUES}, "
                f"found {response.status_code} {media_type}: {problem}"
            )
        messages = [error["message"] for error in problem.get("errors", [])]
        if not any(reason in message for message in messages):
            raise AssertionError(
                f"expected {expression!r} refused because it {reason}, found {messages}"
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
        confirm_idle_snapshots(generator, self._read_series("Generator", generator, "p"), count)

    def confirm_link_delay(self, link: str, snapshots: int) -> None:
        confirm_delay(
            link,
            self._read_series("Link", link, "p0"),
            self._read_series("Link", link, "p1"),
            snapshots,
        )

    def confirm_solve_refused(self, location: str, label: str) -> None:
        if self._refusal is None:
            raise AssertionError(
                f"expected the solve to be refused at {location}, found run {self._get_run()}"
            )
        media_type = self._refusal.headers.get("content-type")
        problem = self._refusal.json()
        if media_type != _PROBLEM_JSON or problem.get("type") != _REFUSED_WEIGHTING:
            raise AssertionError(
                f"expected a {_PROBLEM_JSON} {_REFUSED_WEIGHTING}, found {media_type}: {problem}"
            )
        errors = problem.get("errors", [])
        if not any(error["location"] == location and label in error["message"] for error in errors):
            raise AssertionError(
                f"expected an error at {location} naming {label!r}, found {errors}"
            )

    def _is_run_claimed(self, run_id: str) -> bool:
        return is_run_instruction_claimed(self._solver_harness, run_id)

    def _get_run_path(self) -> str:
        if self._run_path is None:
            refusal = None if self._refusal is None else self._refusal.json()
            raise AssertionError(f"expected a run of the network, found the refusal {refusal}")
        return self._run_path

    def _get_run(self) -> dict[str, Any]:
        """Waits until the run ends, whatever its outcome."""
        if self._run is None:
            self._run = self._wait_until_ended(self._get_run_path())
        return self._run

    def _get_results(self) -> dict[str, Any]:
        if self._results is None:
            response = self._send("GET", f"/runs/{self._get_run()['id']}/results")
            expect(response, httpx.codes.OK)
            self._results = response.json()
        return self._results

    def _query_measure(self, measure: str, component_type: str, component: str) -> dict[str, Any]:
        response = self._send(
            "POST",
            f"/runs/{self._get_run()['id']}/measures:query",
            json={
                "measures": [measure],
                "filters": {"component_type": [component_type], "component": [component]},
                "over_time": True,
            },
        )
        expect(response, httpx.codes.OK)
        rows: list[dict[str, Any]] = response.json()["measures"][0]["rows"]
        if len(rows) != 1:
            raise AssertionError(
                f"expected one row of {measure} for {component_type} {component!r}, found {rows}"
            )
        values = rows[0]["values"]
        if values is None or None in values:
            raise AssertionError(
                f"expected {measure} of {component_type} {component!r} in every snapshot, "
                f"found {rows[0]}"
            )
        return rows[0]

    def _calculate_derived_value(self, expression: str) -> list[float]:
        """The one row's values over time, or its total where it does not vary over time."""
        (row,) = self._get_rows(expression)
        held = row["values"] if row["values"] is not None else [row["total"]]
        if None in held:
            raise AssertionError(f"expected {expression!r} to hold every value, found {held}")
        return [float(value) for value in held]

    def _get_rows(self, expression: str) -> list[dict[str, Any]]:
        result = self._get_derived_result(expression)
        rows: list[dict[str, Any]] = [] if result["value"] is None else result["value"]["rows"]
        if len(rows) != 1:
            raise AssertionError(
                f"expected {expression!r} to hold one row, found {rows} "
                f"with the problem {result['problem']}"
            )
        return rows

    def _get_derived_result(self, expression: str) -> dict[str, Any]:
        """The network holds the derived value, and the run works it out from its results."""
        expect(self._write_derived_value(expression), httpx.codes.OK)
        response = self._send("GET", f"/runs/{self._get_run()['id']}/derived-values")
        expect(response, httpx.codes.OK)
        (result,) = response.json()["derived_values"]
        return dict(result)

    def _write_derived_value(self, expression: str) -> httpx.Response:
        return self._send(
            "PUT",
            f"{self._network_path}/derived-values",
            json={"derived_values": [{"name": "checked", "expression": expression}]},
        )

    def _read_outputs(self, keys: Sequence[SeriesKey]) -> list[list[float]]:
        return [self._read_series(*key) for key in keys]

    def _read_series(self, component_type: str, name: str, attribute: str) -> list[float]:
        outputs = self._get_results()["outputs"]
        values = outputs.get(self._get_url_token(component_type), {}).get(attribute, {}).get(name)
        if isinstance(values, int | float):
            return [float(values)]
        if not isinstance(values, list):
            raise AssertionError(
                f"expected {component_type} {name!r} to report a series of {attribute!r}, "
                f"found {values!r}"
            )
        return [float(value) for value in values]

    def confirm_cancel_refused(self, reason: CancelRefusal) -> None:
        _confirm_problem(
            f"the cancel refused as {reason}",
            self._cancel_refusal,
            httpx.codes.CONFLICT,
            _CANCEL_REFUSALS[reason],
        )

    def confirm_every_cancel_accepted(self) -> None:
        if not self._cancels:
            raise AssertionError("expected a cancel of the run, found none")
        refused = [
            (response.status_code, response.text)
            for response in self._cancels
            if response.status_code != httpx.codes.ACCEPTED
        ]
        if refused:
            raise AssertionError(f"expected every cancel accepted, found refusals {refused}")

    def confirm_results_readable(self) -> None:
        self._get_results()

    def confirm_every_run_succeeded(self) -> None:
        runs = [self._read_ended_run(position) for position in range(len(self._run_ids))]
        failed = [run for run in runs if run["status"] != "succeeded"]
        if not runs or failed:
            raise AssertionError(f"expected every run to succeed, found {runs}")

    def confirm_log_lines(self, source: str, text: str, count: int | None) -> None:
        response = self._send(
            "GET", f"/runs/{self._get_run()['id']}/log", params={"limit": _WHOLE_LOG}
        )
        expect(response, httpx.codes.OK)
        lines: list[dict[str, Any]] = response.json()["lines"]
        confirm_log_read_whole(len(lines), _WHOLE_LOG)
        from_source = [line["text"] for line in lines if line["source"] == source]
        confirm_log_line_count(source, text, count, from_source)

    def confirm_warnings(self, warnings: Sequence[tuple[str, str]]) -> None:
        found = [(warning["type"], warning["detail"]) for warning in self._get_run()["warnings"]]
        if found != list(warnings):
            raise AssertionError(f"expected the run to warn of {list(warnings)}, found {found}")

    def confirm_method_available(self, project: str, network: str, method: str) -> None:
        found = self._find_method_availability(project, network, method)
        if found["is_available"] is not True or found["reason"] is not None:
            raise AssertionError(f"expected method {method!r} to run, found {found}")

    def confirm_method_unavailable(
        self, project: str, network: str, method: str, precondition: str
    ) -> None:
        found = self._find_method_availability(project, network, method)
        if found["is_available"] is not False or found["reason"] != precondition:
            raise AssertionError(
                f"expected method {method!r} not to run, for {precondition!r}, found {found}"
            )

    def _find_method_availability(self, project: str, network: str, method: str) -> dict[str, Any]:
        response = self._send("GET", f"/projects/{project}/networks/{network}/methods")
        expect(response, httpx.codes.OK)
        items: list[dict[str, Any]] = response.json()["items"]
        matching = [item for item in items if item["name"] == method]
        if len(matching) != 1:
            raise AssertionError(f"expected the network to list method {method!r}, found {items}")
        return matching[0]

    def cancel_first(self) -> None:
        response = self._send("POST", f"/runs/{self._get_run_id(0)}/cancel")
        expect(response, httpx.codes.ACCEPTED)

    def wait_until_solving(self) -> None:
        path = self._get_run_path()

        def is_solving() -> bool:
            read = self._send("GET", path)
            expect(read, httpx.codes.OK)
            status = read.json()["status"]
            if status in _RUN_ENDED:
                raise AssertionError(f"expected the run to start solving, found it {status}")
            return status == "running" and not is_next_run_instructed(self._solver_harness)

        wait_until(is_solving, f"the run of {self._network_path!r} to start solving")

    def confirm_first_cancelled(self) -> None:
        run = self._wait_until_ended(f"/runs/{self._get_run_id(0)}")
        if run["status"] != "cancelled":
            raise AssertionError(f"expected the first run to be cancelled, found {run}")

    def confirm_found_only_the_saved_version(self, finding: VersionFinding) -> None:
        run = self._get_run()
        every_filter: dict[str, dict[str, object]] = {
            "solved": {"solved": True},
            "succeeded": {"status": "succeeded"},
            "by run": {"run_id": run["id"]},
            "by version solved": {"parent_version_id": run["network"]["version_id"]},
        }
        filters = every_filter[finding]
        found = [version["version_id"] for version in self._list_versions(filters)]
        if found != [run["output_version_id"]]:
            raise AssertionError(
                f"expected the versions found {finding} to be only {run['output_version_id']}, "
                f"found {found}"
            )

    def confirm_unsolved_versions_name_no_run(self) -> None:
        saved = self._get_run()["output_version_id"]
        every = [version["version_id"] for version in self._list_versions({})]
        unsolved = self._list_versions({"solved": False})
        expected = [version for version in every if version != saved]
        found = [version["version_id"] for version in unsolved]
        named = [version for version in unsolved if version["authoring_run_id"] is not None]
        if found != expected or named:
            raise AssertionError(
                f"expected the unsolved versions {expected}, none naming a run, found {unsolved}"
            )

    def confirm_no_failed_solved_version(self) -> None:
        found = self._list_versions({"solved": True, "status": "failed"})
        if found:
            raise AssertionError(f"expected no solved version that failed, found {found}")

    def confirm_no_solved_version(self) -> None:
        found = self._list_versions({"solved": True})
        if found:
            raise AssertionError(f"expected no solved version, found {found}")

    def confirm_listed_as_updated_by_run(self) -> None:
        run = self._get_run()
        network: dict[str, Any] = run["network"]
        response = self._send("GET", f"{self._network_path}/versions/{run['output_version_id']}")
        expect(response, httpx.codes.OK)
        saved = response.json()["created_at"]
        listed = self._find_listed_network(network["project"], network["name"])["updated_at"]
        if datetime.fromisoformat(listed) != datetime.fromisoformat(saved):
            raise AssertionError(
                f"expected the network listed as last updated at {saved}, found {listed}"
            )

    def confirm_runs_listed(self, project: str, network: str | None, runs: Sequence[int]) -> None:
        params = (
            {"project": project} if network is None else {"project": project, "network": network}
        )
        response = self._send("GET", "/runs", params=params)
        expect(response, httpx.codes.OK)
        found = [run["id"] for run in response.json()["items"]]
        expected = [self._get_run_id(position) for position in runs]
        if found != expected:
            raise AssertionError(f"expected the runs listed as {expected}, found {found}")

    def _get_run_id(self, position: int) -> str:
        if position >= len(self._run_ids):
            raise AssertionError(
                f"expected run {position + 1} of the scenario, found {len(self._run_ids)} runs"
            )
        return self._run_ids[position]

    def _wait_until_ended(self, path: str) -> dict[str, Any]:
        ended: dict[str, Any] = {}

        def has_ended() -> bool:
            read = self._send("GET", path)
            expect(read, httpx.codes.OK)
            ended.update(read.json())
            return ended["status"] in _RUN_ENDED

        wait_until(has_ended, f"the run {path}")
        return ended

    def _list_versions(self, filters: Mapping[str, object]) -> list[dict[str, Any]]:
        response = self._send("GET", f"{self._network_path}/versions", params=dict(filters))
        expect(response, httpx.codes.OK)
        versions: list[dict[str, Any]] = response.json()["items"]
        return versions


def _confirm_problem(
    expected: str, response: httpx.Response | None, status: int, problem_type: str
) -> None:
    if response is None:
        raise AssertionError(f"expected {expected}, found no refusal")
    problem = response.json()
    if response.status_code != status or problem.get("type") != problem_type:
        raise AssertionError(
            f"expected {expected}, a {status} {problem_type}, found {response.status_code}: "
            f"{problem}"
        )
