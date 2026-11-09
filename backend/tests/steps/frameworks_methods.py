from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, ComponentType, Framework, NetworkModel, RunMethod

from tests.steps.api_client import get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.solve_options import SolveOptionsContext


class _MethodsStubFramework(Framework):
    def __init__(self, name: str, declared: tuple[RunMethod, ...]) -> None:
        self._name = name
        self.declared = declared

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return ()

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return self.declared

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@dataclass
class MethodsContext:
    first: Response | None = None
    stub: _MethodsStubFramework | None = None


@pytest.fixture
def methods_context() -> MethodsContext:
    return MethodsContext()


def _methods_url(framework: str) -> str:
    return f"/api/frameworks/{framework}/methods"


def _find_method(context: LifecycleContext, name: str) -> dict[str, Any]:
    matching = [method for method in _body(context)["items"] if method["name"] == name]
    assert len(matching) == 1, _body(context)
    found: dict[str, Any] = matching[0]
    return found


@given(parsers.parse('a stub framework "{framework}" declaring method "{method}"'))
def _(
    methods_context: MethodsContext, monkeypatch: pytest.MonkeyPatch, framework: str, method: str
) -> None:
    stub = _MethodsStubFramework(
        framework, (RunMethod(name=method, label="Before", description="Solves it."),)
    )
    installed = {held.normalised_name: held for held in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    methods_context.stub = stub


@when(parsers.parse('the stub framework\'s method "{method}" is labelled differently'))
def _(methods_context: MethodsContext, method: str) -> None:
    stub = methods_context.stub
    assert stub is not None, "no stub framework was installed"
    stub.declared = tuple(
        held.model_copy(update={"label": "After"}) if held.name == method else held
        for held in stub.declared
    )


@when(parsers.parse('the methods of framework "{framework}" are read'))
def _(lifecycle_context: LifecycleContext, methods_context: MethodsContext, framework: str) -> None:
    response = get(_client(lifecycle_context), _methods_url(framework))
    lifecycle_context.response = response
    methods_context.first = response


@when(parsers.parse('the methods of framework "{framework}" are read asking for descriptions'))
def _(lifecycle_context: LifecycleContext, framework: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{_methods_url(framework)}?descriptions=true"
    )


@when(
    parsers.parse(
        'the methods of framework "{framework}" are read again with the ETag they were served'
    )
)
def _(lifecycle_context: LifecycleContext, methods_context: MethodsContext, framework: str) -> None:
    assert methods_context.first is not None, "nothing was read first"
    etag = methods_context.first.headers["ETag"]
    lifecycle_context.response = _client(lifecycle_context).get(
        _methods_url(framework), headers={"If-None-Match": etag}
    )


@then("the methods are listed in this order")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    expected = [row[0] for row in datatable[1:]]
    assert [method["name"] for method in _body(lifecycle_context)["items"]] == expected


@then(
    parsers.parse(
        'method "{name}" is labelled "{label}", needs nothing, writes "{writes}" and has an '
        "objective"
    )
)
def _(lifecycle_context: LifecycleContext, name: str, label: str, writes: str) -> None:
    method = _find_method(lifecycle_context, name)
    assert (method["label"], method["preconditions"], method["writes"]) == (label, [], writes)
    assert method["has_objective"] is True, method


@then(parsers.parse('method "{name}" offers the options the solve options were read with'))
def _(
    lifecycle_context: LifecycleContext, solve_options_context: SolveOptionsContext, name: str
) -> None:
    assert solve_options_context.first is not None, "the solve options were not read"
    method = _find_method(lifecycle_context, name)
    assert method["options"] == solve_options_context.first.json()["items"]


def _list_described(body: dict[str, Any]) -> list[dict[str, Any]]:
    return [described for method in body["items"] for described in (method, *method["options"])]


@then("no method or option carries a description")
def _(lifecycle_context: LifecycleContext) -> None:
    described = _list_described(_body(lifecycle_context))
    assert [held for held in described if "description" in held] == []


@then("every method and option carries its description")
def _(lifecycle_context: LifecycleContext) -> None:
    described = _list_described(_body(lifecycle_context))
    assert len(described) > 1
    for held in described:
        assert isinstance(held.get("description"), str) and held["description"], held


@then("the ETag is not the one the methods were first served")
def _(lifecycle_context: LifecycleContext, methods_context: MethodsContext) -> None:
    assert methods_context.first is not None, "nothing was read first"
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["ETag"] != methods_context.first.headers["ETag"]


@when(parsers.parse('a run is submitted for "{project}"/"{network}" with method "{method}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, method: str) -> None:
    response = post(
        _client(lifecycle_context), f"{network_url(project, network)}/runs", {"method": method}
    )
    lifecycle_context.response = response
    if response.status_code == 202:
        lifecycle_context.run_id = response.json()["id"]
        lifecycle_context.run_ids.append(lifecycle_context.run_id)


@then(parsers.parse('the run reads method "{method}"'))
def _(lifecycle_context: LifecycleContext, method: str) -> None:
    assert _body(lifecycle_context)["method"] == method, _body(lifecycle_context)


@then(parsers.parse('the run is listed with method "{method}"'))
def _(lifecycle_context: LifecycleContext, method: str) -> None:
    listed = get(_client(lifecycle_context), "/api/runs").json()["items"]
    [run] = [run for run in listed if run["id"] == lifecycle_context.run_id]
    assert run["method"] == method, json.dumps(run)
