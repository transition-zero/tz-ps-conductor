from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx
from pydantic import JsonValue
from tz_ps_testing.solver_harness import (
    Instruction,
    SolveUntilCancelled,
    is_run_instruction_claimed,
    write_next_run_instruction,
)

from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.solved_values import (
    TOLERANCE,
    confirm_delay,
    confirm_idle_snapshots,
    confirm_not_share,
    confirm_share,
    confirm_sums_to_total,
    confirm_values,
)
from tests.acceptance.drivers.solver_harness import build_report
from tests.support.waits import wait_until

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.drivers.interfaces import SeriesKey, VersionFinding

_RUN_ENDED = {"succeeded", "failed", "cancelled"}
_PROBLEM_JSON = "application/problem+json"
_REFUSED_WEIGHTING = "/problems/invalid-snapshot-weightings"
_REFUSED_DERIVED_VALUES = "/problems/invalid-derived-values"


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
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        self._send_run(project, network, framework, params)
        if self._refusal is not None:
            raise AssertionError(
                f"expected the run submitted, found it refused: {self._refusal.json()}"
            )

    def _send_run(
        self, project: str, network: str, framework: str, params: Mapping[str, JsonValue]
    ) -> None:
        self._run_path = None
        self._run_instruction = None
        self._run = None
        self._results = None
        self._refusal = None
        self._framework = framework
        self._network_path = f"/projects/{project}/networks/{network}"
        write_next_run_instruction(self._solver_harness, self._instruction)
        try:
            response = self._send(
                "POST",
                f"/projects/{project}/networks/{network}/runs",
                json={"solve_params": dict(params)},
            )
            if _is_refused_weighting(response):
                self._refusal = response
            else:
                expect(response, httpx.codes.ACCEPTED)
                self._run_path = f"/runs/{response.json()['id']}"
        finally:
            if self._run_path is None:
                write_next_run_instruction(self._solver_harness, None)
        if self._run_path is not None:
            self._run_instruction, self._instruction = self._instruction, None

    def cancel(self) -> None:
        path = self._get_run_path()
        if isinstance(self._run_instruction, SolveUntilCancelled):
            run_id = path.removeprefix("/runs/")
            wait_until(
                lambda: self._is_run_claimed(run_id),
                f"the solver to start the run {run_id!r}",
            )
        response = self._send("POST", f"{path}/cancel")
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
            raise AssertionError("expected a run of the network, found none")
        return self._run_path

    def _get_run(self) -> dict[str, Any]:
        """Waits until the run ends, whatever its outcome."""
        if self._run is None:
            path = self._get_run_path()
            ended: dict[str, Any] = {}

            def has_ended() -> bool:
                read = self._send("GET", path)
                expect(read, httpx.codes.OK)
                ended.update(read.json())
                return ended["status"] in _RUN_ENDED

            wait_until(has_ended, f"the run of {self._network_path!r}")
            self._run = ended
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
        if not isinstance(values, list):
            raise AssertionError(
                f"expected {component_type} {name!r} to report a series of {attribute!r}, "
                f"found {values!r}"
            )
        return [float(value) for value in values]

    def cancel_first(self) -> None:
        raise NotImplementedError

    def wait_until_solving(self) -> None:
        raise NotImplementedError

    def confirm_first_cancelled(self) -> None:
        raise NotImplementedError

    def confirm_found_only_the_saved_version(self, finding: VersionFinding) -> None:
        raise NotImplementedError

    def confirm_unsolved_versions_name_no_run(self) -> None:
        raise NotImplementedError

    def confirm_no_failed_solved_version(self) -> None:
        raise NotImplementedError

    def confirm_listed_as_updated_by_run(self) -> None:
        raise NotImplementedError

    def confirm_runs_listed(self, project: str, network: str | None, runs: Sequence[int]) -> None:
        raise NotImplementedError


def _is_refused_weighting(response: httpx.Response) -> bool:
    return (
        response.status_code == httpx.codes.UNPROCESSABLE_ENTITY
        and response.headers.get("content-type") == _PROBLEM_JSON
        and response.json().get("type") == _REFUSED_WEIGHTING
    )
