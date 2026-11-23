from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Final
from unittest.mock import patch

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkRef, ObjectKey, StepPreview, WorkflowRunRequest
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import list_component_names
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow.errors import StepOutputExpiredError
from tz_ps_workflow.steps import load

from tz_ps_conductor import get_object_store
from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_LIVE_RUN: Final = "live-run"

_CODE_HASH: Final = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

_A_WEEK_AGO: Final = datetime.now(UTC) - timedelta(days=7)


def _save_one_bus() -> NetworkRef:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    network.add_component("Generator", "gas", bus="bus", p_nom=30.0)
    network.save(title="v1")
    return NetworkRef(project="Demo", name="one-bus")


def _run_load(base: NetworkRef) -> WorkflowRun:
    workflow = (
        Workflow("one-load")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
    )
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=base))


def _build_engine() -> WorkflowEngine:
    return WorkflowEngine(get_workflow_run_store(), get_object_store())


def _list_keys_of(run_id: str) -> list[str]:
    return sorted(get_object_store().iterate_keys_under(ObjectKey(f"workflow-run/{run_id}")))


def _read_last_use(run_id: str) -> datetime:
    used_at = get_workflow_run_store().get(run_id).outputs_used_at
    assert used_at is not None
    return used_at


def _build_limit(run_id: str) -> datetime:
    return _read_last_use(run_id) + timedelta(seconds=1)


def _create_live_run() -> None:
    """A run that nobody ended, with one object under its prefix, as a run waiting for a
    process with its step package has."""
    get_workflow_run_store().create(
        _LIVE_RUN, WorkflowRunRequest(code_hash=_CODE_HASH, values={}), executor_id="executor-1"
    )
    key = ObjectKey(f"workflow-run/{_LIVE_RUN}/load/recorded/output.json")
    with get_object_store().open_for_write(key) as stream:
        stream.write(b"{}")


def test_the_sweep_discards_the_outputs_of_a_run_unused_since_the_limit() -> None:
    run = _run_load(_save_one_bus())

    deleted = _build_engine().discard_unused_outputs(_build_limit(run.run_id))

    assert deleted == [run.run_id]
    assert _list_keys_of(run.run_id) == []


def test_a_discard_that_raises_leaves_every_other_object_gone_and_names_the_run() -> None:
    """The listing of the sweep leaves out a run that is marked deleted, so no later sweep
    reaches what this one could not discard. The run stays marked, because a read of a run
    whose objects are half gone must still raise ``StepOutputExpiredError``."""
    run = _run_load(_save_one_bus())
    object_store = get_object_store()
    first = _list_keys_of(run.run_id)[0]
    discard = object_store.discard

    def _discard_but_one(key: ObjectKey) -> None:
        if key == ObjectKey(first):
            raise OSError("the object store is unreachable")
        discard(key)

    # The service turns off propagation for its own loggers, so caplog reads nothing.
    said: list[str] = []
    handler = logging.Handler()
    handler.emit = lambda record: said.append(record.getMessage())  # type: ignore[method-assign]
    logger = logging.getLogger("tz_ps_workflow._durable_runs")
    logger.addHandler(handler)
    try:
        with patch.object(object_store, "discard", _discard_but_one):
            deleted = _build_engine().discard_unused_outputs(_build_limit(run.run_id))
    finally:
        logger.removeHandler(handler)

    assert deleted == [run.run_id]
    assert _list_keys_of(run.run_id) == [first]
    assert any(run.run_id in message for message in said)


def test_the_sweep_leaves_the_outputs_of_a_live_run_of_any_age() -> None:
    _save_one_bus()
    _create_live_run()

    deleted = _build_engine().discard_unused_outputs(datetime(2099, 1, 1, tzinfo=UTC))

    assert deleted == []
    assert _list_keys_of(_LIVE_RUN) != []


def test_a_read_of_a_preview_after_the_sweep_raises_step_output_expired() -> None:
    run = _run_load(_save_one_bus())
    _build_engine().discard_unused_outputs(_build_limit(run.run_id))

    with pytest.raises(StepOutputExpiredError, match="were deleted"):
        run.get_step_preview("load")


def test_a_read_of_an_output_after_the_sweep_raises_step_output_expired() -> None:
    run = _run_load(_save_one_bus())
    _build_engine().discard_unused_outputs(_build_limit(run.run_id))

    with pytest.raises(StepOutputExpiredError, match="were deleted"):
        run.get_step_output("names")


def test_a_read_moves_the_last_use_so_the_sweep_leaves_the_run() -> None:
    # Arrange: a run whose outputs nobody used for a week, so the sweep would delete them.
    run = _run_load(_save_one_bus())
    get_workflow_run_store().record_outputs_used(run.run_id, _A_WEEK_AGO)
    limit = datetime.now(UTC)

    # Act
    run.get_step_preview("names")

    # Assert
    assert _build_engine().discard_unused_outputs(limit) == []
    assert _list_keys_of(run.run_id) != []


def test_a_listing_that_raises_leaves_the_runs_after_it_swept_and_names_the_run() -> None:
    """The sweep marks a run before it lists its objects, so a listing that raises must
    leave that run marked and still reach every run after it."""
    first = _run_load(_save_one_bus())
    second = _run_load(NetworkRef(project="Demo", name="one-bus"))
    object_store = get_object_store()
    iterate = object_store.iterate_keys_under
    raised: list[str] = []

    def _raise_once(prefix: ObjectKey) -> list[ObjectKey]:
        if not raised and prefix.startswith("workflow-run/"):
            raised.append(prefix)
            raise OSError("the object store cannot be read")
        return list(iterate(prefix))

    said: list[str] = []
    handler = logging.Handler()
    handler.emit = lambda record: said.append(record.getMessage())  # type: ignore[method-assign]
    logger = logging.getLogger("tz_ps_workflow._durable_runs")
    logger.addHandler(handler)
    limit = max(_build_limit(first.run_id), _build_limit(second.run_id))
    try:
        with patch.object(object_store, "iterate_keys_under", _raise_once):
            deleted = _build_engine().discard_unused_outputs(limit)
    finally:
        logger.removeHandler(handler)

    assert raised != []
    unlisted = raised[0].removeprefix("workflow-run/")
    swept = second.run_id if unlisted == first.run_id else first.run_id
    assert sorted(deleted) == sorted([first.run_id, second.run_id])
    assert _list_keys_of(swept) == []
    assert any(unlisted in message for message in said)


def _sweep_during(run: WorkflowRun) -> None:
    """The sweep marks and deletes the run between the use that a read records and the read
    of the objects, which is the overlap the guarded write cannot cover."""
    get_workflow_run_store().record_outputs_used(run.run_id, _A_WEEK_AGO)
    _build_engine().discard_unused_outputs(datetime.now(UTC))


def test_a_read_of_an_output_that_the_sweep_takes_mid_read_raises_step_output_expired() -> None:
    run = _run_load(_save_one_bus())
    contents = run._get_contents()  # noqa: SLF001
    read_output = contents.outputs.read_output

    def _sweep_then_read(step_key: str) -> object:
        _sweep_during(run)
        return read_output(step_key)

    with (
        patch.object(contents.outputs, "read_output", _sweep_then_read),
        pytest.raises(StepOutputExpiredError, match="were deleted"),
    ):
        run.get_step_output("names")


def test_a_read_of_a_preview_that_the_sweep_takes_mid_read_raises_step_output_expired() -> None:
    run = _run_load(_save_one_bus())
    contents = run._get_contents()  # noqa: SLF001
    read_preview = contents.previews.read_preview

    def _sweep_then_read(step_key: str) -> StepPreview:
        _sweep_during(run)
        return read_preview(step_key)

    with (
        patch.object(contents.previews, "read_preview", _sweep_then_read),
        pytest.raises(StepOutputExpiredError, match="were deleted"),
    ):
        run.get_step_preview("names")
