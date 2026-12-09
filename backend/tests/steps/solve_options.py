from __future__ import annotations

import functools
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any

import linopy
import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_solver_support import highs_build

from tests.steps.api_client import build_config, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_GUROBI = "gurobi"
_GUROBI_LICENCE_VARIABLE = "GRB_LICENSE_FILE"
_LICENCE_TEXT = "LICENSEID=1\n"


@dataclass
class SolveOptionsContext:
    first: Response | None = None
    gurobi_licence_file: Path | None = None


@pytest.fixture
def solve_options_context() -> SolveOptionsContext:
    return SolveOptionsContext()


def _solve_options_url(framework: str) -> str:
    return f"/api/frameworks/{framework}/solve-options"


def _list_offered_values(option: dict[str, Any]) -> list[str]:
    return [choice["value"] for choice in option["allowed_values"]]


def _find_option(context: LifecycleContext, name: str) -> dict[str, Any]:
    matching = [option for option in _body(context)["items"] if option["name"] == name]
    assert len(matching) == 1, _body(context)
    found: dict[str, Any] = matching[0]
    return found


@when(parsers.parse('the solve options of framework "{framework}" are read'))
def _(
    lifecycle_context: LifecycleContext,
    solve_options_context: SolveOptionsContext,
    framework: str,
) -> None:
    response = get(_client(lifecycle_context), _solve_options_url(framework))
    lifecycle_context.response = response
    solve_options_context.first = response


@when(
    parsers.parse(
        'the solve options of framework "{framework}" are read again with the ETag they were served'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    solve_options_context: SolveOptionsContext,
    framework: str,
) -> None:
    assert solve_options_context.first is not None, "nothing was read first"
    etag = solve_options_context.first.headers["ETag"]
    lifecycle_context.response = _client(lifecycle_context).get(
        _solve_options_url(framework), headers={"If-None-Match": etag}
    )


def _forget_the_gurobi_licence_file(monkeypatch: pytest.MonkeyPatch) -> None:
    # A delenv of an absent variable records nothing to restore, so it is set first.
    monkeypatch.setenv(_GUROBI_LICENCE_VARIABLE, "unset")
    monkeypatch.delenv(_GUROBI_LICENCE_VARIABLE)


@given("no Gurobi licence file is named")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    _forget_the_gurobi_licence_file(monkeypatch)


@then(
    parsers.parse(
        'option "{name}" is a string defaulting to "{default}", offering the solvers licensed '
        "here but gurobi"
    )
)
def _(lifecycle_context: LifecycleContext, name: str, default: str) -> None:
    option = _find_option(lifecycle_context, name)
    assert (option["value_type"], option["default"]) == ("string", default), option
    # linopy's own licensed list would open a gurobipy.Env() here.
    others = [solver for solver in linopy.solvers.available_solvers if solver != _GUROBI]
    statuses = linopy.solvers.check_solver_licenses(*others) if others else {}
    assert _list_offered_values(option) == [solver for solver in others if statuses[solver].ok], (
        option
    )


@given("the config names a Gurobi package folder and a licence file that exists")
def _(
    solve_options_context: SolveOptionsContext,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
    tmp_path: Path,
    default_storage: dict[str, object],
) -> None:
    # The start-up changes the path and the variable for the whole process. linopy caches
    # which solvers are installed for the process, so it reads them before the stand-in is
    # there.
    monkeypatch.setattr(sys, "path", list(sys.path))
    _forget_the_gurobi_licence_file(monkeypatch)
    list(linopy.available_solvers)
    request.addfinalizer(functools.partial(_restore_gurobipy, sys.modules.get("gurobipy")))
    package_path = tmp_path / "solvers" / "gurobipy-14.0.0-cp313"
    (package_path / "gurobipy").mkdir(parents=True)
    (package_path / "gurobipy" / "__init__.py").write_text("", encoding="utf-8")
    licence_file = tmp_path / "gurobi.lic"
    licence_file.write_text(_LICENCE_TEXT, encoding="utf-8")
    section = {"package_path": str(package_path), "licence_file": str(licence_file)}
    monkeypatch.setenv(ENV_VAR, json.dumps(build_config(default_storage, {"gurobi": section})))
    clear_dependencies()
    solve_options_context.gurobi_licence_file = licence_file


def _restore_gurobipy(previous: ModuleType | None) -> None:
    sys.modules.pop("gurobipy", None)
    if previous is not None:
        sys.modules["gurobipy"] = previous


def _get_gurobi_licence_file(context: SolveOptionsContext) -> Path:
    assert context.gurobi_licence_file is not None, "the config names no Gurobi licence file"
    return context.gurobi_licence_file


@when("the Gurobi licence file is removed")
def _(solve_options_context: SolveOptionsContext) -> None:
    _get_gurobi_licence_file(solve_options_context).unlink()


@when("the Gurobi licence file is put back")
def _(solve_options_context: SolveOptionsContext) -> None:
    _get_gurobi_licence_file(solve_options_context).write_text(_LICENCE_TEXT, encoding="utf-8")


@then(parsers.parse('option "{name}" offers "{value}"'))
def _(lifecycle_context: LifecycleContext, name: str, value: str) -> None:
    option = _find_option(lifecycle_context, name)
    assert value in _list_offered_values(option), option


@then(parsers.parse('option "{name}" does not offer "{value}"'))
def _(lifecycle_context: LifecycleContext, name: str, value: str) -> None:
    option = _find_option(lifecycle_context, name)
    assert value not in _list_offered_values(option), option


@then(parsers.parse('option "{name}" names its values as follows'))
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]], name: str) -> None:
    option = _find_option(lifecycle_context, name)
    named = [[choice["value"], choice["label"]] for choice in option["allowed_values"]]
    assert named == datatable[1:], named


@then(parsers.parse('option "{name}" names "{value}" for the HiGHS build installed here'))
def _(lifecycle_context: LifecycleContext, name: str, value: str) -> None:
    option = _find_option(lifecycle_context, name)
    [choice] = [found for found in option["allowed_values"] if found["value"] == value]
    assert choice["label"] == highs_build.build_highs_label(), choice


@then(
    parsers.parse(
        'option "{name}" offers simplex, ipm, ipx, hipo and pdlp, declares no default, '
        'and applies only when "{condition}" is "{value}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, condition: str, value: str) -> None:
    option = _find_option(lifecycle_context, name)
    assert _list_offered_values(option) == ["simplex", "ipm", "ipx", "hipo", "pdlp"], option
    assert option.get("default") is None, option
    assert option["applies_when"] == [{"option": condition, "values": [value]}], option


@then(
    parsers.parse(
        'option "{name}" accepts only these keys, and applies only when "{condition}" is "{value}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    datatable: list[list[str]],
    name: str,
    condition: str,
    value: str,
) -> None:
    option = _find_option(lifecycle_context, name)
    assert option["allowed_keys"] == [row[0] for row in datatable[1:]], option
    assert option["applies_when"] == [{"option": condition, "values": [value]}], option


@then(parsers.parse('option "{name}" is a boolean defaulting to {default}'))
def _(lifecycle_context: LifecycleContext, name: str, default: str) -> None:
    option = _find_option(lifecycle_context, name)
    assert (option["value_type"], option["default"]) == ("boolean", default == "true"), option


@then("the options are listed in this order")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    expected = [row[0] for row in datatable[1:]]
    assert [option["name"] for option in _body(lifecycle_context)["items"]] == expected


@then("the options carry these labels")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    labels = {option["name"]: option["label"] for option in _body(lifecycle_context)["items"]}
    assert {name: labels[name] for name, _ in datatable[1:]} == dict(datatable[1:]), labels


@then(parsers.parse('every option is grouped under "{slug}" labelled "{label}"'))
def _(lifecycle_context: LifecycleContext, slug: str, label: str) -> None:
    options = _body(lifecycle_context)["items"]
    assert options, "no option was served"
    groups = {(option["group"]["slug"], option["group"]["label"]) for option in options}
    assert groups == {(slug, label)}, groups


_INSTALLED_HIGHS = "<the installed HiGHS build>"


@then("the options are grouped as follows")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    grouped = [
        [option["name"], option["group"]["slug"], option["group"]["label"]]
        for option in _body(lifecycle_context)["items"]
    ]
    expected = [
        [name, slug, highs_build.build_highs_label() if label == _INSTALLED_HIGHS else label]
        for name, slug, label in datatable[1:]
    ]
    assert grouped == expected, grouped


@when(
    parsers.parse('a run is submitted for "{project}"/"{network}" with solve params \'{params}\'')
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, params: str) -> None:
    response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/runs",
        {"solve_params": json.loads(params)},
    )
    lifecycle_context.response = response
    if response.status_code == 202:
        lifecycle_context.run_id = response.json()["id"]
        lifecycle_context.run_ids.append(lifecycle_context.run_id)


@then(parsers.parse("the run reads solve params '{params}'"))
def _(lifecycle_context: LifecycleContext, params: str) -> None:
    assert _body(lifecycle_context)["solve_params"] == json.loads(params), _body(lifecycle_context)


@then("the run is listed with the solve params it reads")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = get(_client(lifecycle_context), "/api/runs").json()["items"]
    [run] = [run for run in listed if run["id"] == lifecycle_context.run_id]
    assert run["solve_params"] == _body(lifecycle_context)["solve_params"], run


def _read_run(context: LifecycleContext, run_id: str) -> dict[str, Any]:
    response = get(_client(context), f"/api/runs/{run_id}")
    assert response.status_code == 200, response.json()
    run: dict[str, Any] = response.json()
    return run


@then("the second run solved the version the first run authored")
def _(lifecycle_context: LifecycleContext) -> None:
    first, second = (_read_run(lifecycle_context, run_id) for run_id in lifecycle_context.run_ids)
    assert second["network"]["version_id"] == first["output_version_id"], (first, second)


@then("each run's results are read at the version it authored, naming that run")
def _(lifecycle_context: LifecycleContext) -> None:
    authored = []
    for run_id in lifecycle_context.run_ids:
        run = _read_run(lifecycle_context, run_id)
        network = run["network"]
        results = get(
            _client(lifecycle_context),
            f"{network_url(network['project'], network['name'])}/results"
            f"?version={run['output_version_id']}",
        )
        assert results.status_code == 200, results.json()
        assert results.json()["authoring_run_id"] == run_id, results.json()
        authored.append(run["output_version_id"])
    assert len(set(authored)) == len(lifecycle_context.run_ids), authored


@then("no run is listed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert get(_client(lifecycle_context), "/api/runs").json()["total"] == 0
