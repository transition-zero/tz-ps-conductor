"""The steps here share ``lifecycle_context`` with api_lifecycle.py, ``workflow_run_context``
with workflow_runs.py, and ``workflow_run_reads_context`` with workflow_run_reads.py."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Final

from pytest_bdd import given, parsers, then, when
from tz_ps_models import UNASSIGNED_PROJECT_TOKEN, ObjectKey, PreviewTable, StepPreview
from tz_ps_testing.workflow_runs import NO_DELETIONS
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow._step_previews import StepPreviews

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.framework_description import _send
from tests.steps.workflow_run_reads import WorkflowRunReadsContext, _get_run_id
from tests.steps.workflow_runs import WorkflowRunContext, _get_run
from tz_ps_conductor import get_object_store
from tz_ps_conductor.dependencies import get_workflow_run_store

_GENERATORS: Final = 25

_ONE_SECOND: Final = timedelta(seconds=1)


def _build_preview(step_key: str) -> StepPreview:
    """A solve's preview, as the engine writes one: the plain fields of its result, and the
    first rows of each table of its network."""
    generators = PreviewTable(
        name="Generator",
        columns=("name", "p_nom"),
        rows=(("gas", 110.0), ("solar", 0.0)),
        row_count=_GENERATORS,
    )
    return StepPreview(
        step_key=step_key,
        value={"is_feasible": True, "objective": "NaN", "detail": None},
        is_cut=False,
        tables=(generators,),
    )


def _post(context: LifecycleContext, url: str, body: dict[str, Any]) -> None:
    assert context.client is not None, "no API has been started"
    context.response = context.client.post(url, json=body)


def _build_save_url(context: WorkflowRunContext) -> str:
    return f"/api/workflow-runs/{_get_run(context).run_id}:save-step-output"


@given(parsers.parse('workflow run "{label}" has a preview of the step "{step_key}"'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, step_key: str) -> None:
    run_id = _get_run_id(workflow_run_reads_context, label)
    previews = StepPreviews(run_id, get_object_store())
    previews.write_preview(step_key, None)
    # The builder reads the output in memory, so the preview is written in its final form.
    key = previews._build_key(run_id, step_key)  # noqa: SLF001
    with get_object_store().open_for_write(key) as stream:
        stream.write(_build_preview(step_key).model_dump_json().encode("utf-8"))


@given(parsers.parse('the cache deletes the outputs of workflow run "{label}"'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    store = get_workflow_run_store()
    run_id = _get_run_id(workflow_run_reads_context, label)
    used_at = store.get(run_id).outputs_used_at
    assert used_at is not None, "the run has not ended, so its outputs have no last use"
    engine = WorkflowEngine(store, get_object_store(), NO_DELETIONS)
    assert engine.discard_unused_outputs(used_at + _ONE_SECOND) == [run_id]


@when("the cache deletes the outputs of the run")
def _(workflow_run_context: WorkflowRunContext) -> None:
    store = get_workflow_run_store()
    run_id = _get_run(workflow_run_context).run_id
    used_at = store.get(run_id).outputs_used_at
    assert used_at is not None, "the run has not ended, so its outputs have no last use"
    engine = WorkflowEngine(store, get_object_store(), NO_DELETIONS)
    assert engine.discard_unused_outputs(used_at + _ONE_SECOND) == [run_id]


@when(parsers.parse('the network of the step "{step_key}" of the run is gone'))
def _(workflow_run_context: WorkflowRunContext, step_key: str) -> None:
    """What the end of a run deleted before this release."""
    run_id = _get_run(workflow_run_context).run_id
    object_store = get_object_store()
    prefix = ObjectKey(f"workflow-run/{run_id}/{step_key}/recorded/value")
    for key in list(object_store.iterate_keys_under(prefix)):
        object_store.discard(key)


@when(parsers.parse('the preview of the step "{step_key}" of workflow run "{label}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    step_key: str,
    label: str,
) -> None:
    run_id = _get_run_id(workflow_run_reads_context, label)
    _send(lifecycle_context, f"/api/workflow-runs/{run_id}/preview?step={step_key}")


@then(parsers.parse('the preview holds the table "{name}" with {kept:d} of {total:d} rows'))
def _(lifecycle_context: LifecycleContext, name: str, kept: int, total: int) -> None:
    tables = {table["name"]: table for table in _body(lifecycle_context)["tables"]}
    assert name in tables, tables
    assert (len(tables[name]["rows"]), tables[name]["row_count"]) == (kept, total)


@then(parsers.parse('the preview reads the objective "{objective}"'))
def _(lifecycle_context: LifecycleContext, objective: str) -> None:
    assert _body(lifecycle_context)["value"]["objective"] == objective


@when(parsers.parse('the output of the step "{step_key}" is saved as the new network "{name}"'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    step_key: str,
    name: str,
) -> None:
    body = {"step_key": step_key, "as_new_network": {"project": "Demo", "name": name}}
    _post(lifecycle_context, _build_save_url(workflow_run_context), body)


@when(
    parsers.parse(
        'the output of the step "{step_key}" is saved as the new network "{name}" at a version'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    step_key: str,
    name: str,
) -> None:
    """A new network has no version, so the request is refused before the save starts."""
    body = {
        "step_key": step_key,
        "as_new_network": {"project": "Demo", "name": name, "version_id": "0" * 40},
    }
    _post(lifecycle_context, _build_save_url(workflow_run_context), body)


@when(
    parsers.parse(
        'the output of the step "{step_key}" is saved as the new network "{name}" in the '
        "unassigned project"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    step_key: str,
    name: str,
) -> None:
    """The API writes the unassigned project as its reserved token, so a client that sends a
    reference back names that token."""
    body = {
        "step_key": step_key,
        "as_new_network": {"project": UNASSIGNED_PROJECT_TOKEN, "name": name},
    }
    _post(lifecycle_context, _build_save_url(workflow_run_context), body)


@when(parsers.parse('the output of the step "{step_key}" is saved with no target'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    step_key: str,
) -> None:
    _post(lifecycle_context, _build_save_url(workflow_run_context), {"step_key": step_key})


@then(parsers.parse('the saved network is "{project}" / "{name}"'))
def _(lifecycle_context: LifecycleContext, project: str, name: str) -> None:
    body = _body(lifecycle_context)
    assert (body["project"], body["name"]) == (project, name)
    assert body["version_id"]
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    assert location == f"/api/projects/{project}/networks/{name}", location


@then(parsers.parse('the versions of "{name}" name the run\'s step "{step_key}"'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_context: WorkflowRunContext,
    name: str,
    step_key: str,
) -> None:
    _send(lifecycle_context, f"/api/projects/Demo/networks/{name}/versions")
    (version,) = _body(lifecycle_context)["items"]
    assert version["authoring_step"] == {
        "workflow_run_id": _get_run(workflow_run_context).run_id,
        "step_key": step_key,
    }


@when(
    parsers.parse(
        'the saved versions of the workflow "{workflow}" in project "{project}" are listed'
    )
)
def _(lifecycle_context: LifecycleContext, workflow: str, project: str) -> None:
    _send(lifecycle_context, f"/api/projects/{project}/workflows/{workflow}/saved-versions")


@then(parsers.parse('the saved versions name the steps "{first}" and "{second}"'))
def _(lifecycle_context: LifecycleContext, first: str, second: str) -> None:
    body = _body(lifecycle_context)
    assert sorted(item["step_key"] for item in body["items"]) == sorted([first, second])
    assert body["total"] == 2


@then("the saved versions hold no save")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["items"], body["total"]) == ([], 0)
