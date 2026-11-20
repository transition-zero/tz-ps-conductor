from __future__ import annotations

from dataclasses import dataclass
from typing import Final

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import StepRecord, StepStatus, VersionId, WorkflowRunStatus
from tz_ps_workflow import WorkflowRun

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import get
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_PROJECT: Final = "Demo"
_NETWORK: Final = "short-of-supply"
_HOURS: Final = 24
_PEAK_HOUR: Final = 18
_GAS_PRICE: Final = 50.0


@dataclass
class WorkflowRunContext:
    base_version: VersionId | None = None
    run: WorkflowRun | None = None


@pytest.fixture
def workflow_run_context() -> WorkflowRunContext:
    return WorkflowRunContext()


def _get_run(context: WorkflowRunContext) -> WorkflowRun:
    assert context.run is not None, "no workflow ran"
    return context.run


def _save_proving_network(gas_mw: float, generator: str) -> VersionId:
    Project.create(_PROJECT)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == _PEAK_HOUR) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component("Generator", generator, bus="bus", p_nom=gas_mw, marginal_cost=_GAS_PRICE)
    return network.save(title="v1").version_id


def _list_records(context: WorkflowRunContext) -> list[StepRecord]:
    return _get_run(context).list_step_statuses()


def _find_record(context: WorkflowRunContext, step_key: str) -> StepRecord | None:
    return next((record for record in _list_records(context) if record.step_key == step_key), None)


def _get_record(context: WorkflowRunContext, step_key: str) -> StepRecord:
    record = _find_record(context, step_key)
    assert record is not None, f"the run has no step {step_key!r}: {_list_records(context)}"
    return record


@when("every network is listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/networks")


@when(parsers.parse('every network is listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/networks?{query}")


@then(parsers.parse("the network listing reads {pairs}"))
def _(lifecycle_context: LifecycleContext, pairs: str) -> None:
    expected = [pair.strip().replace('"', "") for pair in pairs.split(",")]
    items = _body(lifecycle_context)["items"]
    assert [f"{item['project']}/{item['name']}" for item in items] == expected, items


@then(parsers.parse("the network listing reports {total:d} networks in total"))
def _(lifecycle_context: LifecycleContext, total: int) -> None:
    assert _body(lifecycle_context)["total"] == total, _body(lifecycle_context)


@given(parsers.parse("the proving network with {gas_mw:g} MW of gas"))
def _(workflow_run_context: WorkflowRunContext, gas_mw: float) -> None:
    workflow_run_context.base_version = _save_proving_network(gas_mw, "gas")


@then(parsers.parse('the workflow run ends "{status}"'))
def _(workflow_run_context: WorkflowRunContext, status: str) -> None:
    state = _get_run(workflow_run_context).get_status()
    assert state.status is WorkflowRunStatus(status), (state, _list_records(workflow_run_context))


@then(parsers.parse('the step "{step_key}" did not run'))
def _(workflow_run_context: WorkflowRunContext, step_key: str) -> None:
    assert _find_record(workflow_run_context, step_key) is None


@then("the proving network has one version only")
def _(workflow_run_context: WorkflowRunContext) -> None:
    versions = Project.get(_PROJECT).list_versions(_NETWORK)
    assert [version.version_id for version in versions] == [workflow_run_context.base_version]


@then(
    parsers.re(
        r'^the step "(?P<step_key>[^"]+)" failed with "(?P<error_type>[^"]+)", '
        r'with a message that names "(?P<word>[^"]+)"$'
    )
)
def _(workflow_run_context: WorkflowRunContext, step_key: str, error_type: str, word: str) -> None:
    record = _get_record(workflow_run_context, step_key)
    assert (record.status, record.error_type) == (StepStatus.FAILED, error_type), record
    assert word in (record.error_message or ""), record
