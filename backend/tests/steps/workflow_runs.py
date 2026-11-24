from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Final

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    AuthoringStep,
    ComponentKey,
    LogSource,
    NetworkRef,
    NetworkStatus,
    StepRecord,
    StepStatus,
    VersionId,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_testing.workflow_steps import list_amounts
from tz_ps_workflow import Branch, LoopBody, LoopInput, LoopItem, Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Set,
    SolveResult,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

from tz_ps_conductor import get_runner
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_PROJECT: Final = "Demo"
_NETWORK: Final = "short-of-supply"
_HOURS: Final = 24
_PEAK_HOUR: Final = 18
_GAS_PRICE: Final = 50.0
_FIRST_GAS_MW: Final = 30.0
_STEP_MW: Final = 20.0
_GAS: Final = ComponentKey(component_type="Generator", name="gas")
_RAISES_MW: Final = [20.0, 20.0, 40.0, 20.0]
_PASS_ROW_KEY: Final = re.compile(r".+/\d+")
_LOG_LINES: Final = 1000

# Each pass solves the network of the step before it, so a whole loop is five PyPSA solves.
_RUN_SECONDS: Final = 300.0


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


def _build_raise_gas() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=_STEP_MW)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    "Generator",
                    "gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_raise_each() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .add_step("raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(LoopItem()))
    )
    return (
        Workflow("raise-each")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("amounts", list_amounts, amounts=_RAISES_MW)
        .add_for_each("raise-each", start=Output("load"), items=Output("amounts"), body=body)
    )


def _build_price_check() -> Workflow:
    return (
        Workflow("price-check")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_price", float)
        .add_step("load", load, Var("base"))
        .add_step(
            "set-price",
            update_component,
            Output("load"),
            "Generator",
            "gas",
            marginal_cost=Set(Var("gas_price")),
        )
        .add_condition(
            "if-expensive",
            Var("gas_price") > _GAS_PRICE,
            then=Branch().add_step(
                "cap-gas",
                update_component,
                Output("set-price"),
                "Generator",
                "gas",
                marginal_cost=Set(_GAS_PRICE),
            ),
            otherwise=Branch(),
        )
        .add_step("solve", solve)
    )


def _build_one_solve() -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _run_to_end(context: WorkflowRunContext, workflow: Workflow, **values: Any) -> None:
    base = NetworkRef(project=_PROJECT, name=_NETWORK)
    context.run = get_finished_run(
        workflow.run(project=_PROJECT, base=base, **values), seconds=_RUN_SECONDS
    )


def _list_records(context: WorkflowRunContext) -> list[StepRecord]:
    return _get_run(context).list_step_statuses()


def _find_record(context: WorkflowRunContext, step_key: str) -> StepRecord | None:
    return next((record for record in _list_records(context) if record.step_key == step_key), None)


def _get_record(context: WorkflowRunContext, step_key: str) -> StepRecord:
    record = _find_record(context, step_key)
    assert record is not None, f"the run has no step {step_key!r}: {_list_records(context)}"
    return record


def _get_solve_result(context: WorkflowRunContext, step_key: str) -> SolveResult:
    output = _get_run(context).get_step_output(step_key)
    assert isinstance(output, SolveResult), output
    return output


def _build_solve_key(pass_number: int) -> str:
    return f"raise-loop/{pass_number}/solve"


def _list_pass_numbers(first: int, last: int) -> list[int]:
    return list(range(first, last + 1))


def _calculate_gas_mw_of_pass(pass_number: int) -> float:
    return _FIRST_GAS_MW + _STEP_MW * (pass_number - 1)


def _build_gas_and_status(network: Network) -> tuple[object, NetworkStatus]:
    return network.model.find_value(_GAS, "p_nom"), network.model.status


def _read_solved_gas_and_status(
    context: WorkflowRunContext, record: StepRecord
) -> tuple[object, NetworkStatus]:
    return _build_gas_and_status(_get_solve_result(context, record.step_key).network)


def _list_quoted(text: str) -> list[str]:
    return re.findall(r'"([^"]*)"', text)


def _list_numbers(text: str) -> list[float]:
    return [float(number) for number in re.findall(r"\d+(?:\.\d+)?", text)]


def _read_rows(datatable: list[list[str]]) -> list[dict[str, str]]:
    header, *rows = datatable
    return [dict(zip(header, row, strict=True)) for row in rows]


def _list_pass_rows(context: WorkflowRunContext, loop_id: str) -> list[StepRecord]:
    pattern = re.compile(rf"{re.escape(loop_id)}/\d+")
    return [record for record in _list_records(context) if pattern.fullmatch(record.step_key)]


def _get_current_version() -> Network:
    return Project.get(_PROJECT).get_network(_NETWORK)


def _validate_written_by_the_run(context: WorkflowRunContext, network: Network, step: str) -> None:
    info = network.version_info
    assert info is not None
    expected = AuthoringStep(workflow_run_id=_get_run(context).run_id, step_key=step)
    written = (info.authoring_step, info.parent_version_id)
    assert written == (expected, context.base_version), info


@given(parsers.parse("the proving network with {gas_mw:g} MW of gas"))
def _(workflow_run_context: WorkflowRunContext, gas_mw: float) -> None:
    workflow_run_context.base_version = _save_proving_network(gas_mw, "gas")


@given(
    parsers.parse('the proving network with {gas_mw:g} MW of gas in a generator called "{name}"')
)
def _(workflow_run_context: WorkflowRunContext, gas_mw: float, name: str) -> None:
    workflow_run_context.base_version = _save_proving_network(gas_mw, name)


@when("the raise-gas workflow runs to its end")
def _(workflow_run_context: WorkflowRunContext) -> None:
    _run_to_end(workflow_run_context, _build_raise_gas())


@when(parsers.parse("the raise-gas workflow runs to its end with a pass limit of {limit:d}"))
def _(workflow_run_context: WorkflowRunContext, limit: int) -> None:
    _run_to_end(workflow_run_context, _build_raise_gas(), max_passes=limit)


@when("the raise-each workflow runs to its end")
def _(workflow_run_context: WorkflowRunContext) -> None:
    _run_to_end(workflow_run_context, _build_raise_each())


@when(parsers.parse('the raise-each workflow runs up to "{step_key}"'))
def _(workflow_run_context: WorkflowRunContext, step_key: str) -> None:
    _run_to_end(workflow_run_context, _build_raise_each(), up_to=step_key)


@when(parsers.parse('the raise-gas workflow runs up to "{step_key}"'))
def _(workflow_run_context: WorkflowRunContext, step_key: str) -> None:
    _run_to_end(workflow_run_context, _build_raise_gas(), up_to=step_key)


@when(parsers.parse("the price-check workflow runs to its end with a gas price of {price:g}"))
def _(workflow_run_context: WorkflowRunContext, price: float) -> None:
    _run_to_end(workflow_run_context, _build_price_check(), gas_price=price)


@when("the one-solve workflow runs to its end")
def _(workflow_run_context: WorkflowRunContext) -> None:
    _run_to_end(workflow_run_context, _build_one_solve())


@then(parsers.parse('the workflow run ends "{status}"'))
def _(workflow_run_context: WorkflowRunContext, status: str) -> None:
    state = _get_run(workflow_run_context).get_status()
    assert state.status is WorkflowRunStatus(status), (state, _list_records(workflow_run_context))


@then(
    'the solves of the passes read "infeasible" at 30, 50, 70 and 90 MW of gas, '
    'then "succeeded" at 110 MW'
)
def _(workflow_run_context: WorkflowRunContext) -> None:
    solves = [
        (record.step_key, record.status, *_read_solved_gas_and_status(workflow_run_context, record))
        for record in _list_records(workflow_run_context)
        if record.step_key.endswith("/solve")
    ]
    infeasible, succeeded = StepStatus.INFEASIBLE, StepStatus.SUCCEEDED
    assert solves == [
        ("raise-loop/1/solve", infeasible, 30.0, NetworkStatus.INFEASIBLE),
        ("raise-loop/2/solve", infeasible, 50.0, NetworkStatus.INFEASIBLE),
        ("raise-loop/3/solve", infeasible, 70.0, NetworkStatus.INFEASIBLE),
        ("raise-loop/4/solve", infeasible, 90.0, NetworkStatus.INFEASIBLE),
        ("raise-loop/5/solve", succeeded, 110.0, NetworkStatus.SUCCEEDED),
    ], solves


@then(
    parsers.parse(
        "the current version of the proving network has {gas_mw:g} MW of gas, "
        'and the run\'s step "{step_key}" wrote it'
    )
)
def _(workflow_run_context: WorkflowRunContext, gas_mw: float, step_key: str) -> None:
    current = _get_current_version()
    assert current.model.find_value(_GAS, "p_nom") == pytest.approx(gas_mw, abs=1e-6), current.model
    _validate_written_by_the_run(workflow_run_context, current, step_key)


@then(
    parsers.parse(
        'the current version of the proving network has the status "{status}" and an '
        'objective of {objective:g} EUR, and the run\'s step "{step_key}" wrote it'
    )
)
def _(
    workflow_run_context: WorkflowRunContext, status: str, objective: float, step_key: str
) -> None:
    current = _get_current_version()
    assert current.model.status is NetworkStatus(status), current.version_info
    assert current.objective == pytest.approx(objective, abs=0.01), current.objective
    _validate_written_by_the_run(workflow_run_context, current, step_key)


@then(parsers.re(r'^the step "(?P<step_key>[^"]+)" reads "(?P<status>[^"]+)"$'))
def _(workflow_run_context: WorkflowRunContext, step_key: str, status: str) -> None:
    assert _get_record(workflow_run_context, step_key).status is StepStatus(status)


@then(
    parsers.parse(
        'the last pass is pass {number:d}, whose solve reads "{status}" at {gas_mw:g} MW of gas'
    )
)
def _(workflow_run_context: WorkflowRunContext, number: int, status: str, gas_mw: float) -> None:
    passes = {
        int(record.step_key.split("/")[1])
        for record in _list_records(workflow_run_context)
        if record.step_key.startswith("raise-loop/")
    }
    assert max(passes) == number, passes
    assert _get_record(workflow_run_context, _build_solve_key(number)).status is StepStatus(status)
    result = _get_solve_result(workflow_run_context, _build_solve_key(number))
    assert result.network.model.find_value(_GAS, "p_nom") == pytest.approx(gas_mw, abs=1e-6), result


@then(parsers.parse('the solves of the passes of "{loop_id}" read {amounts} MW of gas'))
def _(workflow_run_context: WorkflowRunContext, loop_id: str, amounts: str) -> None:
    solves = [
        record
        for record in _list_records(workflow_run_context)
        if record.step_key.startswith(f"{loop_id}/") and record.step_key.endswith("/solve")
    ]
    gas = [_read_solved_gas_and_status(workflow_run_context, record)[0] for record in solves]
    assert gas == pytest.approx(_list_numbers(amounts), abs=1e-6), gas


@then(parsers.parse('the passes of "{loop_id}" have these rows'))
def _(workflow_run_context: WorkflowRunContext, loop_id: str, datatable: list[list[str]]) -> None:
    rows = [
        {
            "pass": record.step_key.rsplit("/", 1)[1],
            "status": record.status.value,
            "item": record.item,
        }
        for record in _list_pass_rows(workflow_run_context, loop_id)
    ]
    expected = [{**row, "item": float(row["item"])} for row in _read_rows(datatable)]
    assert rows == expected, rows


@then("the status of each pass of the run is the status of its row")
def _(workflow_run_context: WorkflowRunContext) -> None:
    rows = {
        record.step_key: record.status.value
        for record in _list_records(workflow_run_context)
        if _PASS_ROW_KEY.fullmatch(record.step_key)
    }
    passes = _get_run(workflow_run_context).list_pass_statuses()
    answered = {f"{state.loop_key}/{state.passes[-1]}": state.status.value for state in passes}
    assert rows and answered == rows, (answered, rows)


@then(parsers.parse('the step "{step_key}" did not run'))
def _(workflow_run_context: WorkflowRunContext, step_key: str) -> None:
    assert _find_record(workflow_run_context, step_key) is None


@then("the proving network has one version only")
def _(workflow_run_context: WorkflowRunContext) -> None:
    versions = Project.get(_PROJECT).list_versions(_NETWORK)
    assert [version.version_id for version in versions] == [workflow_run_context.base_version]


@then(parsers.re(r'^the step "(?P<step_key>[^"]+)" failed with "(?P<error_type>[^"]+)"$'))
def _(workflow_run_context: WorkflowRunContext, step_key: str, error_type: str) -> None:
    record = _get_record(workflow_run_context, step_key)
    assert (record.status, record.error_type) == (StepStatus.FAILED, error_type), record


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


@then(parsers.parse("the steps of the run are {steps}"))
def _(workflow_run_context: WorkflowRunContext, steps: str) -> None:
    keys = [record.step_key for record in _list_records(workflow_run_context)]
    assert keys == _list_quoted(steps), keys


@then(parsers.parse('each step of the run reads "{status}"'))
def _(workflow_run_context: WorkflowRunContext, status: str) -> None:
    statuses = {record.step_key: record.status for record in _list_records(workflow_run_context)}
    assert set(statuses.values()) == {StepStatus(status)}, statuses


@then(parsers.parse('the objective of the step "{step_key}" is {objective:g} EUR'))
def _(workflow_run_context: WorkflowRunContext, step_key: str, objective: float) -> None:
    result = _get_solve_result(workflow_run_context, step_key)
    assert result.objective == pytest.approx(objective, abs=0.01), result


@then(
    parsers.parse(
        'the solves of passes {first:d} to {last:d} read "{status}", '
        'each with a reason that names "{word}"'
    )
)
def _(
    workflow_run_context: WorkflowRunContext, first: int, last: int, status: str, word: str
) -> None:
    for number in _list_pass_numbers(first, last):
        record = _get_record(workflow_run_context, _build_solve_key(number))
        assert record.status is StepStatus(status), record
        assert word in (record.detail or ""), record


@then(
    parsers.parse(
        "the output of the solve of each of passes {first:d} to {last:d} is a result that is "
        "not feasible, with the same reason and no objective"
    )
)
def _(workflow_run_context: WorkflowRunContext, first: int, last: int) -> None:
    for number in _list_pass_numbers(first, last):
        result = _get_solve_result(workflow_run_context, _build_solve_key(number))
        reason = _get_record(workflow_run_context, _build_solve_key(number)).detail
        assert (result.is_feasible, result.detail, result.objective) == (False, reason, None)


@then(
    parsers.parse(
        "the network in the result of each of passes {first:d} to {last:d} has the status "
        '"{status}" and the gas of its pass'
    )
)
def _(workflow_run_context: WorkflowRunContext, first: int, last: int, status: str) -> None:
    for number in _list_pass_numbers(first, last):
        network = _get_solve_result(workflow_run_context, _build_solve_key(number)).network
        assert _build_gas_and_status(network) == (
            _calculate_gas_mw_of_pass(number),
            NetworkStatus(status),
        )


@then(
    parsers.parse(
        "the log of the solve run of each of passes {first:d} to {last:d} holds the solver's output"
    )
)
def _(workflow_run_context: WorkflowRunContext, first: int, last: int) -> None:
    for number in _list_pass_numbers(first, last):
        run_id = _get_solve_result(workflow_run_context, _build_solve_key(number)).run_id
        log = get_runner().runs.read_log(run_id, limit=_LOG_LINES)
        solver_lines = [line.text for line in log.lines if line.source is LogSource.SOLVER]
        assert any("infeasible" in text.lower() for text in solver_lines), solver_lines


@then(
    parsers.parse(
        'the solves of passes {first:d} to {last:d} still read "{status}" after the later '
        'steps ran and the run ended "{run_status}"'
    )
)
def _(
    workflow_run_context: WorkflowRunContext,
    first: int,
    last: int,
    status: str,
    run_status: str,
) -> None:
    run = _get_run(workflow_run_context)
    assert run.get_status().status is WorkflowRunStatus(run_status)
    later = _get_record(workflow_run_context, "save")
    for number in _list_pass_numbers(first, last):
        record = _get_record(workflow_run_context, _build_solve_key(number))
        assert record.finished_at is not None and record.finished_at <= later.started_at, record
        assert record.status is StepStatus(status), record
