from __future__ import annotations

import json
from typing import Any
from uuid import uuid4

import tz_ps_pypsa
from tz_ps_models import NetworkRef, ObjectKey
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import (
    Readings,
    build_label_groups,
    find_each_label,
    load,
    read_each_label,
)
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow._step_outputs import OutputTypes, StepOutputs

from tz_ps_conductor.dependencies import get_object_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_NETWORK = "short-of-supply"

_LABELS = ("first", "second")


def _save_short_of_supply() -> None:
    Project.create(RUN_PROJECT)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = RUN_PROJECT
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[100.0, 80.0])
    network.save(title="v1")


def _build_base_network() -> Network:
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    return network


def _write_then_read(step_key: str, output_type: object, output: object) -> object:
    """A run discards the networks of a step that is not a solve once it ends, so the read
    back of a recorded tuple goes through the store while those networks are still there."""
    outputs = StepOutputs(uuid4().hex, get_object_store(), OutputTypes({step_key: output_type}, {}))
    outputs.write_output(step_key, output)
    return outputs.read_output(step_key)


def _run_read_each_label() -> WorkflowRun:
    _save_short_of_supply()
    workflow = (
        Workflow("readings")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("readings", read_each_label, Output("load"), *_LABELS)
    )
    base = NetworkRef(project=RUN_PROJECT, name=_NETWORK)
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=base))


def _read_record(run: WorkflowRun, step_key: str) -> dict[str, Any]:
    key = ObjectKey(f"workflow-run/{run.run_id}/{step_key}/recorded/output.json")
    with get_object_store().open_for_read_seekable(key) as stream:
        record: dict[str, Any] = json.loads(stream.read())
    return record


def test_a_recorded_tuple_of_models_reads_back_with_the_network_of_each_member() -> None:
    # Arrange
    written = read_each_label(_build_base_network(), *_LABELS)

    # Act
    output = _write_then_read("readings", Readings, written)

    # Assert
    assert isinstance(output, Readings)
    assert [reading.label for reading in output.readings] == list(_LABELS)
    assert [reading.net.name for reading in output.readings] == list(_LABELS)
    assert [len(reading.net.list_components("Bus")) for reading in output.readings] == [1, 1]


def test_each_member_of_a_recorded_tuple_keeps_its_network_under_its_own_key() -> None:
    # Arrange / Act
    run = _run_read_each_label()

    # Assert
    members = _read_record(run, "readings")["value"]["model"]["fields"]["readings"]["tuple"]
    prefix = f"workflow-run/{run.run_id}/readings/recorded/value/readings"
    assert [member["model"]["fields"]["net"]["network"]["topology"] for member in members] == [
        f"{prefix}/0/net/topology.json",
        f"{prefix}/1/net/topology.json",
    ]


def test_a_recorded_tuple_of_tuples_reads_back_with_the_network_of_each_member() -> None:
    # Arrange
    written = build_label_groups(_build_base_network(), *_LABELS)

    # Act
    output = _write_then_read("groups", tuple[tuple[Network, ...], ...], written)

    # Assert
    assert isinstance(output, tuple)
    groups = [group for group in output if isinstance(group, tuple)]
    assert [[net.name for net in group] for group in groups] == [[label] for label in _LABELS]


def test_a_recorded_tuple_declared_beside_none_reads_back_as_a_tuple_of_networks() -> None:
    """One member, because the union holds two arguments: the tuple and None. A member type
    read from the union itself would pair that one member with two types."""
    # Arrange
    written = find_each_label(_build_base_network(), _LABELS[0])

    # Act
    output = _write_then_read("found", tuple[Network, ...] | None, written)

    # Assert
    assert isinstance(output, tuple)
    assert [net.name for net in output] == [_LABELS[0]]
