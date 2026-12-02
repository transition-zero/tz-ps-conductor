from __future__ import annotations

import json
from pathlib import Path
from typing import Final
from unittest.mock import patch

import pytest
import tz_ps_pypsa
from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef, ObjectKey, RecordResult, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import append_solve_result
from tz_ps_workflow import Var, Workflow, WorkflowRun
from tz_ps_workflow._feasibility import FeasibilityReport
from tz_ps_workflow._step_objects import build_handover_keys
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs
from tz_ps_workflow.errors import StepOutputNotKeptError, UnsupportedValueError
from tz_ps_workflow.steps import SolveResult, load, solve

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import get_object_store
from tz_ps_conductor.dependencies import get_workflow_run_store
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


def _run_load_and_solve(kept: Path) -> WorkflowRun:
    workflow = (
        Workflow("one-solve")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("kept", str)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("keep", append_solve_result, path=Var("kept"))
    )
    return get_finished_run(
        workflow.run(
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


def _read_record(run: WorkflowRun, step_key: str) -> dict[str, object]:
    key = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/output.json")
    with get_object_store().open_for_read_seekable(key) as stream:
        record: dict[str, object] = json.loads(stream.read().decode("utf-8"))
    return record


def test_a_run_that_ended_keeps_no_network_of_a_step_that_is_not_a_solve(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_keys_under(f"workflow-run/{run.run_id}/load/recorded/value") == []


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


def test_the_output_of_a_step_that_is_not_a_solve_raises_after_the_run(tmp_path: Path) -> None:
    _save_one_bus()

    run = _run_load_and_solve(tmp_path / "kept.jsonl")

    with pytest.raises(StepOutputNotKeptError, match="only a solve"):
        run.get_step_output("load")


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


class _NetworkHolder(BaseModel):
    """A step output that holds a network and says nothing about a solve."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    network: Network


class _SolveLikeHolder(_NetworkHolder, FeasibilityReport):
    """The class a step answers, which is a report of a solve: a step that declares
    ``_NetworkHolder`` can answer this."""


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


def test_a_report_reads_back_once_the_run_discards_the_network_of_an_earlier_step() -> None:
    run_id = "report-that-outlives-an-earlier-step"
    outputs = _write_a_report_of_a_replayed_network(run_id)

    outputs.discard_networks("shape")

    report = outputs.read_output("report")
    assert isinstance(report, SolveResult)
    assert [component.name for component in report.network.list_components("Bus")] == ["bus"]


def test_a_discard_that_raises_for_one_step_leaves_the_networks_of_the_others_gone() -> None:
    """A step whose handover the store refuses must not keep the handovers of the steps
    after it."""
    outputs = StepOutputs(
        "one-refused-step",
        get_object_store(),
        OutputTypes({"first": Network, "second": Network, "third": Network}, {}),
    )
    for step_key in ("first", "second", "third"):
        outputs.write_output(step_key, _build_one_bus_in_memory())
    refused = "workflow-run/one-refused-step/first/recorded/value/topology.json"
    discard = get_object_store().discard

    def _refuse_the_first(key: ObjectKey) -> None:
        if key == ObjectKey(refused):
            raise PermissionError("the file is open")
        discard(key)

    with patch.object(get_object_store(), "discard", _refuse_the_first):
        for step_key in ("first", "second", "third"):
            outputs.discard_networks(step_key)

    assert _list_keys_under("workflow-run/one-refused-step/second/recorded") == [
        "workflow-run/one-refused-step/second/recorded/output.json"
    ]
    assert _list_keys_under("workflow-run/one-refused-step/third/recorded") == [
        "workflow-run/one-refused-step/third/recorded/output.json"
    ]


def test_the_end_of_a_run_frees_the_target_of_a_solve_that_ran_under_the_step_s_own_key() -> None:
    """A step that calls ``solve`` with no id solves into ``<step key>/output/``, and its
    record names that handover in place of a copy, so the end of the run frees it."""
    run_id = "a-step-that-solved-into-its-own-prefix"
    outputs = _build_outputs(run_id)
    keys = build_handover_keys(f"workflow-run/{run_id}/shape/output")
    _build_one_bus_in_memory().write_handover(keys)
    outputs.write_output("shape", Network.load_handover(keys))

    outputs.discard_networks_not_kept()

    assert _list_keys_under(f"workflow-run/{run_id}/shape/output") == []


def test_a_record_under_a_loop_s_key_names_its_own_handover_and_not_a_pass_s() -> None:
    """A loop's key is a prefix of the keys of its passes, so a loop that records a network
    of a pass must keep a copy of its own: the pass's handover goes when the run ends."""
    run_id = "a-loop-of-one-pass"
    outputs = StepOutputs(
        run_id, get_object_store(), OutputTypes({"shape": Network, "loop": Network}, {})
    )
    outputs.write_output("loop/1/shape", _build_one_bus_in_memory())
    replayed = outputs.read_output("loop/1/shape")
    assert isinstance(replayed, Network)
    outputs.write_output("loop", replayed)

    outputs.discard_networks("loop/1/shape")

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


def test_the_end_of_a_run_frees_the_network_that_a_step_of_a_union_type_answered() -> None:
    """A step that declares ``Network | SolveResult`` and answers a plain network is not a
    solve, whatever the union holds, so the end of the run frees that network."""
    run_id = "a-step-of-a-union-type"
    outputs = StepOutputs(
        run_id, get_object_store(), OutputTypes({"shape": Network | SolveResult}, {})
    )
    outputs.write_output("shape", _build_one_bus_in_memory())

    outputs.discard_networks_not_kept()

    assert _list_keys_under(f"workflow-run/{run_id}/shape/recorded/value") == []


def test_the_end_of_a_run_keeps_the_network_of_a_report_the_declared_type_does_not_name() -> None:
    """The engine reads the output itself to record a step as infeasible, so the end of the
    run must read the recorded class too: a step that declares a plain model and answers a
    ``FeasibilityReport`` is a solve, and keeps its network."""
    run_id = "a-report-outside-the-declared-type"
    outputs = StepOutputs(run_id, get_object_store(), OutputTypes({"shape": _NetworkHolder}, {}))
    output = _SolveLikeHolder(is_feasible=True, detail=None, network=_build_one_bus_in_memory())
    outputs.write_output("shape", output)

    outputs.discard_networks_not_kept()

    kept = outputs.read_output("shape")
    assert isinstance(kept, _NetworkHolder)
    assert [component.name for component in kept.network.list_components("Bus")] == ["bus"]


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


def test_a_discard_that_left_a_topology_without_its_series_reads_as_not_kept() -> None:
    """The store refuses one object of a handover and takes the other, so the record names a
    topology whose series is gone. The parquet reader answers for that with an error of its
    own, which no caller of ``get_step_output`` can read."""
    run_id = "a-step-of-a-partial-discard"
    outputs = StepOutputs(run_id, get_object_store(), OutputTypes({"shape": Network}, {}))
    outputs.write_output("shape", _build_one_bus_with_a_series())
    refused = ObjectKey(f"workflow-run/{run_id}/shape/recorded/value/topology.json")
    discard = get_object_store().discard

    def _refuse_the_topology(key: ObjectKey) -> None:
        if key == refused:
            raise PermissionError("the file is open")
        discard(key)

    with patch.object(get_object_store(), "discard", _refuse_the_topology):
        outputs.discard_networks("shape")

    with pytest.raises(StepOutputNotKeptError, match="is gone"):
        outputs.read_output("shape")


def test_a_run_whose_end_another_process_recorded_keeps_every_network(tmp_path: Path) -> None:
    """The process that lost the run must leave the networks for the one that replays it.
    The store answers CONFLICT to a process that another took the run from."""
    _save_one_bus()
    store = get_workflow_run_store()
    record_outcome = store.record_outcome

    def _answer_conflict(
        run_id: str, held_by: str | None, status: WorkflowRunStatus, note: str | None = None
    ) -> RecordResult:
        record_outcome(run_id, held_by, status, note)
        return RecordResult.CONFLICT

    with patch.object(store, "record_outcome", _answer_conflict):
        run = _run_load_and_solve(tmp_path / "kept.jsonl")

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_handovers_under(f"workflow-run/{run.run_id}/load/recorded/value") != []


def test_the_end_of_a_run_discards_a_network_that_an_earlier_attempt_recorded() -> None:
    """The steps to discard come from storage, not from what this attempt ran, so a run that
    a recovery ends frees what an earlier attempt of it recorded."""
    run_id = "a-run-of-two-attempts"
    _build_outputs(run_id).write_output("shape", _build_one_bus_in_memory())

    _build_outputs(run_id).discard_networks_not_kept()

    assert _list_keys_under(f"workflow-run/{run_id}/shape/recorded/value") == []


def test_the_end_of_a_run_keeps_the_network_of_a_solve_that_an_earlier_attempt_recorded() -> None:
    run_id = "a-solve-of-an-earlier-attempt"
    outputs = _build_outputs(run_id)
    outputs.write_output(
        "report",
        SolveResult(
            is_feasible=True,
            detail=None,
            objective=1.0,
            run_id=run_id,
            network=_build_one_bus_in_memory(),
        ),
    )

    _build_outputs(run_id).discard_networks_not_kept()

    report = outputs.read_output("report")
    assert isinstance(report, SolveResult)
    assert [component.name for component in report.network.list_components("Bus")] == ["bus"]
