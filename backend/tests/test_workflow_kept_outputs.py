from __future__ import annotations

import json
from pathlib import Path
from typing import Final
from unittest.mock import patch

import pytest
import tz_ps_pypsa
from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef, ObjectKey, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import append_solve_result
from tz_ps_workflow import Var, Workflow, WorkflowRun
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs
from tz_ps_workflow.errors import (
    EarlierOutputNotFoundError,
    StepOutputNotKeptError,
    TypeMismatchError,
    UnsupportedValueError,
)
from tz_ps_workflow.steps import SolveResult, load, solve

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import get_object_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_HOURS: Final = 24


def _save_one_bus() -> None:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=200.0, marginal_cost=50.0)
    network.save(title="v1")


def _build_load_and_solve() -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("kept", str)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("keep", append_solve_result, path=Var("kept"))
    )


def _run_load_and_solve(kept: Path) -> WorkflowRun:
    return get_finished_run(
        _build_load_and_solve().run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(kept),
        ),
        seconds=TIMEOUT_SECONDS,
    )


def _list_keys_under(prefix: str) -> list[str]:
    return sorted(get_object_store().iterate_keys_under(ObjectKey(prefix)))


def _list_handovers_under(prefix: str) -> list[str]:
    """Each object of the network itself, so a preview, a JSON record and the run values do
    not count as a copy of it."""
    parts = ("topology.json", "series.parquet")
    return [key for key in _list_keys_under(prefix) if key.endswith(parts)]


def _discard_handovers_under(prefix: str) -> None:
    """What the end of a run deleted before this release, so a test can read a record whose
    network is gone."""
    for key in _list_handovers_under(prefix):
        get_object_store().discard(ObjectKey(key))


def _read_record(run: WorkflowRun, step_key: str) -> dict[str, object]:
    key = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/output.json")
    with get_object_store().open_for_read_seekable(key) as stream:
        record: dict[str, object] = json.loads(stream.read().decode("utf-8"))
    return record


def test_a_run_that_ended_keeps_the_network_of_a_step_that_is_not_a_solve(
    tmp_path: Path,
) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    prefix = f"workflow-run/{run.run_id}/load/recorded/value"
    assert _list_handovers_under(prefix) == [
        f"{prefix}/series.parquet",
        f"{prefix}/topology.json",
    ]


def test_a_run_that_ended_keeps_the_network_of_its_solve(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    prefix = f"workflow-run/{run.run_id}/solve"
    assert _list_keys_under(f"{prefix}/output") == [
        f"{prefix}/output/run_values.parquet",
        f"{prefix}/output/series.parquet",
        f"{prefix}/output/topology.json",
    ]


def test_a_solve_keeps_one_copy_of_its_network(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    prefix = f"workflow-run/{run.run_id}/solve"
    assert _list_handovers_under(prefix) == [
        f"{prefix}/output/series.parquet",
        f"{prefix}/output/topology.json",
    ]


def test_the_record_of_a_solve_names_the_handover_the_solve_wrote(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    record = _read_record(run, "solve")
    network = record["value"]["model"]["fields"]["network"]["network"]  # type: ignore[index]
    assert network["topology"] == f"workflow-run/{run.run_id}/solve/output/topology.json"


def test_a_run_that_ended_keeps_every_json_record_whole(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    assert _read_record(run, "load")["value"] is not None
    assert _read_record(run, "solve")["value"] is not None


def test_the_output_of_a_step_that_is_not_a_solve_reads_after_the_run(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    output = run.get_step_output("load")
    assert isinstance(output, Network)
    assert [component.name for component in output.list_components("Bus")] == ["bus"]


def test_a_run_from_a_step_is_refused_when_the_network_of_a_reused_step_is_gone(
    tmp_path: Path,
) -> None:
    """A run of a release that kept the network of a solve alone holds a record whose network
    is gone, and a start that read the record alone would fail at its first reuse."""
    # Arrange
    _save_one_bus()
    earlier = _run_load_and_solve(tmp_path / "kept.jsonl")
    _discard_handovers_under(f"workflow-run/{earlier.run_id}/load/recorded/value")
    assert _read_record(earlier, "load")["value"] is not None

    # Act, Assert
    with pytest.raises(EarlierOutputNotFoundError) as refusal:
        _build_load_and_solve().run_from(earlier, "solve")
    assert "'load'" in str(refusal.value)


def test_the_preview_of_a_step_stays_after_the_run_ends(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    assert run.get_step_preview("load").tables != ()


def _build_outputs(run_id: str) -> StepOutputs:
    return StepOutputs(
        run_id, get_object_store(), OutputTypes({"shape": Network, "report": SolveResult}, {})
    )


def _build_one_bus_in_memory() -> Network:
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    return network


def _build_one_bus_with_a_series() -> Network:
    """A network whose handover holds a parquet object that a read of it opens."""
    network = _build_one_bus_in_memory()
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    return network


class _NetworkAndLimit(BaseModel):
    """A network, and after it a number that JSON cannot hold."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    network: Network
    limit: float


def _write_a_report_of_a_replayed_network(run_id: str) -> StepOutputs:
    """A replay reads the network of an earlier step back from its handover, so the network
    that the report answers holds the keys of that step."""
    outputs = _build_outputs(run_id)
    outputs.write_output("shape", _build_one_bus_in_memory())
    replayed = outputs.read_output("shape")
    assert isinstance(replayed, Network)
    assert replayed.find_unchanged_handover() is not None
    outputs.write_output(
        "report",
        SolveResult(is_feasible=True, detail=None, objective=1.0, run_id=run_id, network=replayed),
    )
    return outputs


def test_a_report_names_its_own_handover_and_not_the_one_of_an_earlier_step() -> None:
    run_id = "report-of-a-replayed-network"

    _write_a_report_of_a_replayed_network(run_id)

    key = ObjectKey(f"workflow-run/{run_id}/report/recorded/output.json")
    with get_object_store().open_for_read_seekable(key) as stream:
        record = json.loads(stream.read().decode("utf-8"))
    network = record["value"]["model"]["fields"]["network"]["network"]
    assert network["topology"] == (
        f"workflow-run/{run_id}/report/recorded/value/network/topology.json"
    )


def test_the_record_of_a_network_with_no_dimension_names_no_run_values_by_label() -> None:
    """A release from before that key refuses a record that holds it, a null one included."""
    run_id = "record-an-earlier-release-reads"

    _build_outputs(run_id).write_output("shape", _build_one_bus_in_memory())

    key = ObjectKey(f"workflow-run/{run_id}/shape/recorded/output.json")
    with get_object_store().open_for_read_seekable(key) as stream:
        record = json.loads(stream.read().decode("utf-8"))
    assert "run_values_by_label" not in record["value"]["network"]
    assert record["value"]["network"]["topology"]


def test_a_report_reads_back_once_the_network_of_an_earlier_step_is_gone() -> None:
    run_id = "report-that-outlives-an-earlier-step"
    outputs = _write_a_report_of_a_replayed_network(run_id)

    _discard_handovers_under(f"workflow-run/{run_id}/shape/recorded/value")

    report = outputs.read_output("report")
    assert isinstance(report, SolveResult)
    assert [component.name for component in report.network.list_components("Bus")] == ["bus"]


def test_a_record_under_a_loop_s_key_names_its_own_handover_and_not_a_pass_s() -> None:
    """A loop's key is a prefix of the keys of its passes, so a loop that records a network
    of a pass must keep a copy of its own: the pass owns its handover."""
    run_id = "a-loop-of-one-pass"
    outputs = StepOutputs(
        run_id, get_object_store(), OutputTypes({"shape": Network, "loop": Network}, {})
    )
    outputs.write_output("loop/1/shape", _build_one_bus_in_memory())
    replayed = outputs.read_output("loop/1/shape")
    assert isinstance(replayed, Network)
    outputs.write_output("loop", replayed)

    _discard_handovers_under(f"workflow-run/{run_id}/loop/1/shape/recorded/value")

    kept = outputs.read_output("loop")
    assert isinstance(kept, Network)
    assert [component.name for component in kept.list_components("Bus")] == ["bus"]


def test_a_write_that_cannot_finish_leaves_no_handover_of_its_own() -> None:
    """A float that JSON cannot hold fails the write after the network went to storage, and
    no record then names that handover."""
    run_id = "a-write-that-fails"
    outputs = StepOutputs(run_id, get_object_store(), OutputTypes({"report": _NetworkAndLimit}, {}))
    output = _NetworkAndLimit(network=_build_one_bus_in_memory(), limit=float("nan"))

    with pytest.raises(UnsupportedValueError):
        outputs.write_output("report", output)

    assert _list_keys_under(f"workflow-run/{run_id}/report") == []


def test_a_read_that_fails_while_the_handover_is_whole_keeps_its_own_error() -> None:
    """Only an absent object reads as a network that is gone. Every other failure of a read,
    such as a store that cannot be reached, keeps its own error."""
    run_id = "a-read-that-fails-on-a-whole-handover"
    outputs = StepOutputs(run_id, get_object_store(), OutputTypes({"shape": Network}, {}))
    outputs.write_output("shape", _build_one_bus_in_memory())

    def _refuse_the_read(keys: object) -> Network:
        raise PermissionError("the object store is unreachable")

    with (
        patch.object(Network, "load_handover", _refuse_the_read),
        pytest.raises(PermissionError),
    ):
        outputs.read_output("shape")


def test_a_handover_that_lost_its_series_reads_as_not_kept() -> None:
    """A read of a record whose series is gone, while its topology stays, answers with an
    error of the parquet reader's own, which no caller of ``get_step_output`` can read."""
    run_id = "a-step-of-a-partial-discard"
    outputs = StepOutputs(run_id, get_object_store(), OutputTypes({"shape": Network}, {}))
    outputs.write_output("shape", _build_one_bus_with_a_series())

    get_object_store().discard(
        ObjectKey(f"workflow-run/{run_id}/shape/recorded/value/series.parquet")
    )

    with pytest.raises(StepOutputNotKeptError, match="is gone"):
        outputs.read_output("shape")


def test_a_recorded_network_is_refused_where_the_step_now_answers_another_type() -> None:
    """A run from a step reads the earlier run's record through the type that the new code
    gives the step. A step replaced by one that answers a bool must not get the network,
    which a condition after it would read as true."""
    # Arrange
    run_id = "a-step-that-now-answers-a-bool"
    _build_outputs(run_id).write_output("shape", _build_one_bus_in_memory())
    changed = StepOutputs(run_id, get_object_store(), OutputTypes({"shape": bool}, {}))

    # Act, Assert
    with pytest.raises(TypeMismatchError) as refusal:
        changed.read_output("shape")
    assert "bool" in str(refusal.value)
