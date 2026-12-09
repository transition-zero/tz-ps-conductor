from __future__ import annotations

from typing import Any, Final

import pytest
import tz_ps_pypsa
from tz_ps_models import StepStatus
from tz_ps_workflow import BranchOutcome, BranchResults, MissingReportValueError
from tz_ps_workflow._reports import build_report as build_report_of
from tz_ps_workflow.errors import UnreadableResultError
from tz_ps_workflow.steps import ComponentResult, Objective, SolveResult, read_results

from tz_ps_conductor.network import Network

_OBJECTIVE: Final = 1234.5


def _build_solved_network() -> Network:
    """A solved network in memory: the solve builds 50 MW of wind and 20 MW of battery."""
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "bus")
    network.add_component(
        "Generator", "solar", bus="bus", carrier="solar", p_nom_extendable=True, p_max_pu=[1.0, 0.0]
    )
    network.add_component("StorageUnit", "battery", bus="bus", p_nom_extendable=True)
    document: dict[str, Any] = network.model_dump()
    document["status"] = "succeeded"
    document["metadata"] = {"OBJECTIVE": _OBJECTIVE}
    document["parameters"] += [
        _build_output("Generator", "solar", "p_nom_opt", [50.0]),
        _build_output("StorageUnit", "battery", "p_nom_opt", [20.0]),
        _build_output("Generator", "solar", "p", [50.0, 0.0], kind="series"),
    ]
    return Network.parse_model(document)


def _build_non_finite_network(held: float) -> Network:
    """The solve wrote a non-finite number into a result, as an unbounded limit does."""
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "bus")
    network.add_component("Generator", "solar", bus="bus", p_nom_extendable=True)
    document: dict[str, Any] = network.model_dump()
    document["status"] = "succeeded"
    document["metadata"] = {"OBJECTIVE": _OBJECTIVE}
    document["parameters"] += [_build_output("Generator", "solar", "p_nom_opt", [held])]
    return Network.parse_model(document)


def _build_output(
    component_type: str, name: str, attribute: str, values: list[float], kind: str = "constant"
) -> dict[str, Any]:
    return {
        "component_type": component_type,
        "component_name": name,
        "attribute": attribute,
        "value_kind": kind,
        "values": values,
    }


def _build_solve_result(objective: float | None = _OBJECTIVE) -> SolveResult:
    return SolveResult(
        is_feasible=True,
        detail=None,
        objective=objective,
        run_id="run-1",
        network=_build_solved_network(),
    )


def _build_results(*outcomes: BranchOutcome[dict[str, float]]) -> BranchResults[dict[str, float]]:
    return BranchResults(outcomes=outcomes)


def _build_outcome(
    number: int,
    price: float,
    *,
    status: StepStatus = StepStatus.SUCCEEDED,
    values: dict[str, float] | None = None,
    reason: str | None = None,
) -> BranchOutcome[dict[str, float]]:
    return BranchOutcome(
        branch_key=f"sweep/{number}",
        values={"price": price},
        status=status,
        reason=reason,
        output=values,
    )


def test_read_results_reads_one_number_for_each_keyword() -> None:
    # Act
    values = read_results(
        _build_solve_result(),
        solar_mw=ComponentResult(component_type="Generator", name="solar", attribute="p_nom_opt"),
        battery_mw=ComponentResult(
            component_type="StorageUnit", name="battery", attribute="p_nom_opt"
        ),
        cost_eur=Objective(),
    )

    # Assert
    assert values == {"solar_mw": 50.0, "battery_mw": 20.0, "cost_eur": _OBJECTIVE}


def test_read_results_refuses_an_attribute_that_holds_more_than_one_number() -> None:
    with pytest.raises(UnreadableResultError, match="holds no one finite number in 'p'"):
        read_results(
            _build_solve_result(),
            solar=ComponentResult(component_type="Generator", name="solar", attribute="p"),
        )


def test_read_results_refuses_a_component_that_is_not_there() -> None:
    with pytest.raises(UnreadableResultError, match="Generator 'wind'"):
        read_results(
            _build_solve_result(),
            wind=ComponentResult(component_type="Generator", name="wind", attribute="p_nom_opt"),
        )


def test_read_results_refuses_a_solve_that_recorded_no_objective() -> None:
    with pytest.raises(UnreadableResultError, match="recorded no objective"):
        read_results(_build_solve_result(objective=None), cost=Objective())


def test_a_report_holds_one_row_for_each_branch_in_the_order_of_the_branches() -> None:
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, values={"solar_mw": 0.0, "cost_eur": 10.0}),
        _build_outcome(2, 120.0, values={"solar_mw": 5.0, "cost_eur": 20.0}),
    )

    # Act
    report = build_report_of("table", results)

    # Assert
    assert report.columns == ("solar_mw", "cost_eur")
    assert [row.row_key for row in report.rows] == ["sweep/1", "sweep/2"]
    assert report.list_values("solar_mw") == [0.0, 5.0]


def test_a_row_that_failed_holds_its_status_and_its_reason_and_no_value() -> None:
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, values={"cost_eur": 10.0}),
        _build_outcome(2, 120.0, status=StepStatus.FAILED, reason="the solve failed"),
    )

    # Act
    report = build_report_of("table", results)

    # Assert
    failed = report.rows[1]
    assert (failed.status, failed.reason, dict(failed.values)) == (
        StepStatus.FAILED,
        "the solve failed",
        {},
    )
    assert report.list_values("cost_eur") == [10.0, None]


def test_a_row_that_did_not_succeed_holds_no_value_whatever_its_last_step_gave() -> None:
    """``BranchOutcome`` is public, so a report is built from outcomes it did not make."""
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, status=StepStatus.FAILED, values={"cost_eur": 10.0})
    )

    # Act
    report = build_report_of("table", results)

    # Assert
    assert dict(report.rows[0].values) == {}
    assert report.columns == ()


def test_get_values_raises_and_names_each_row_with_no_value() -> None:
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, values={"cost_eur": 10.0}),
        _build_outcome(2, 120.0, status=StepStatus.FAILED, reason="the solve failed"),
        _build_outcome(3, 160.0, status=StepStatus.FAILED, reason="the solve failed"),
    )
    report = build_report_of("table", results)

    # Act / Assert
    with pytest.raises(MissingReportValueError, match="'sweep/2', 'sweep/3'"):
        report.get_values("cost_eur")


def test_get_values_answers_every_value_when_each_row_holds_one() -> None:
    results = _build_results(
        _build_outcome(1, 80.0, values={"cost_eur": 10.0}),
        _build_outcome(2, 120.0, values={"cost_eur": 20.0}),
    )

    assert build_report_of("table", results).get_values("cost_eur") == [10.0, 20.0]


def test_a_column_the_report_does_not_hold_is_refused() -> None:
    report = build_report_of("table", _build_results(_build_outcome(1, 80.0, values={"a": 1.0})))

    with pytest.raises(MissingReportValueError, match="no column 'b'"):
        report.list_values("b")


def test_the_frame_holds_the_row_key_the_branch_values_the_status_and_each_column() -> None:
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, values={"cost_eur": 10.0}),
        _build_outcome(2, 120.0, status=StepStatus.FAILED, reason="the solve failed"),
    )

    # Act
    frame = build_report_of("table", results).build_frame()

    # Assert
    assert list(frame.columns) == ["row", "status", "reason", "given.price", "value.cost_eur"]
    assert list(frame["row"]) == ["sweep/1", "sweep/2"]
    assert list(frame["given.price"]) == [80.0, 120.0]
    assert list(frame["status"]) == ["succeeded", "failed"]
    assert frame["value.cost_eur"][0] == 10.0


def test_the_frame_keeps_a_branch_value_and_a_collected_value_that_share_a_name() -> None:
    """Each source keeps a namespace of its own, so neither overwrites the other, and a
    branch value named after a system column survives too."""
    # Arrange
    results = _build_results(
        _build_outcome(1, 80.0, values={"price": 11.0, "status": 12.0, "row": 13.0}),
    )

    # Act
    frame = build_report_of("table", results).build_frame()

    # Assert
    assert list(frame.columns) == [
        "row",
        "status",
        "reason",
        "given.price",
        "value.price",
        "value.status",
        "value.row",
    ]
    assert (frame["row"][0], frame["status"][0]) == ("sweep/1", "succeeded")
    assert (frame["given.price"][0], frame["value.price"][0]) == (80.0, 11.0)
    assert (frame["value.status"][0], frame["value.row"][0]) == (12.0, 13.0)


@pytest.mark.parametrize("held", [float("inf"), float("-inf"), float("nan")])
def test_read_results_refuses_a_non_finite_value(held: float) -> None:
    """A report is stored as JSON, which writes a non-finite number as null and cannot read it
    back, so the whole run's reports would fail to load."""
    solved = _build_non_finite_network(held)

    with pytest.raises(UnreadableResultError, match="one finite number"):
        read_results(
            SolveResult(is_feasible=True, detail=None, objective=1.0, run_id="run", network=solved),
            solar_mw=ComponentResult(
                component_type="Generator", name="solar", attribute="p_nom_opt"
            ),
        )


def test_read_results_refuses_a_non_finite_objective() -> None:
    with pytest.raises(UnreadableResultError, match="one finite number"):
        read_results(
            SolveResult(
                is_feasible=True,
                detail=None,
                objective=float("inf"),
                run_id="run",
                network=_build_solved_network(),
            ),
            cost_eur=Objective(),
        )
