from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    RunMethod,
    SolveOption,
    SolveOptions,
    SolveOptionType,
)

from tests.steps.api_client import get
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


def _install_stub(
    methods_context: MethodsContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    declared: tuple[RunMethod, ...],
) -> None:
    stub = _MethodsStubFramework(framework, declared)
    installed = {held.normalised_name: held for held in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    methods_context.stub = stub


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring method "{method}" with option "{option}" that '
        'writes inputs, and method "{hidden}" that is not offered'
    )
)
def _(
    methods_context: MethodsContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    method: str,
    option: str,
    hidden: str,
) -> None:
    writing = SolveOption(
        name=option,
        value_type=SolveOptionType.BOOLEAN,
        default=False,
        description="Fixes once the solve succeeds.",
        writes_inputs=True,
    )
    declared = (
        RunMethod(
            name=method,
            label="Solve",
            description="Solves it.",
            options=SolveOptions(options=(writing,)),
        ),
        RunMethod(name=hidden, label="Fix", description="Fixes it.", is_offered=False),
    )
    _install_stub(methods_context, monkeypatch, framework, declared)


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


@then(
    parsers.parse(
        'method "{name}" is labelled "{label}", needs "{first}" and "{second}", writes '
        '"{writes}" and has an objective'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    label: str,
    first: str,
    second: str,
    writes: str,
) -> None:
    method = _find_method(lifecycle_context, name)
    assert (method["label"], method["preconditions"], method["writes"]) == (
        label,
        [first, second],
        writes,
    )
    assert method["has_objective"] is True, method


@then(
    parsers.parse(
        'method "{name}" is labelled "{label}", needs "{precondition}", writes "{writes}", has '
        "no objective and takes no options"
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, label: str, precondition: str, writes: str
) -> None:
    method = _find_method(lifecycle_context, name)
    assert (method["label"], method["preconditions"], method["writes"]) == (
        label,
        [precondition],
        writes,
    )
    assert (method["has_objective"], method["options"]) == (False, []), method


@then(
    parsers.parse(
        'method "{name}" is labelled "{label}", needs nothing, writes "{writes}" and has no '
        "objective"
    )
)
def _(lifecycle_context: LifecycleContext, name: str, label: str, writes: str) -> None:
    method = _find_method(lifecycle_context, name)
    assert (method["label"], method["preconditions"], method["writes"]) == (label, [], writes)
    assert method["has_objective"] is False, method


@then(parsers.parse('method "{name}" offers the options {first}, {middle} and {last}'))
def _(lifecycle_context: LifecycleContext, name: str, first: str, middle: str, last: str) -> None:
    expected = [first, *middle.split(", "), last]
    options = _find_method(lifecycle_context, name)["options"]
    assert [option["name"] for option in options] == expected, options


@then(parsers.parse('method "{name}" is offered, and its option "{option}" writes inputs'))
def _(lifecycle_context: LifecycleContext, name: str, option: str) -> None:
    method = _find_method(lifecycle_context, name)
    writing = {held["name"]: held["writes_inputs"] for held in method["options"]}
    assert (method["is_offered"], writing) == (True, {option: True}), method


@then(
    parsers.parse(
        'method "{name}" is offered, and its options that write inputs are {first} and '
        '{second}, each a boolean defaulting to false under the group "{slug}" labelled '
        '"{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    first: str,
    second: str,
    slug: str,
    label: str,
) -> None:
    method = _find_method(lifecycle_context, name)
    writing = [held for held in method["options"] if held["writes_inputs"]]
    assert method["is_offered"] is True, method
    assert [
        (held["name"], held["value_type"], held["default"], held["group"]) for held in writing
    ] == [
        (option, "boolean", False, {"slug": slug, "label": label}) for option in (first, second)
    ], writing


@then(
    parsers.parse(
        'method "{name}" is offered, and its one option that writes inputs is {option}, a '
        'boolean defaulting to false under the group "{slug}" labelled "{label}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, option: str, slug: str, label: str) -> None:
    method = _find_method(lifecycle_context, name)
    writing = [held for held in method["options"] if held["writes_inputs"]]
    assert method["is_offered"] is True, method
    assert [
        (held["name"], held["value_type"], held["default"], held["group"]) for held in writing
    ] == [(option, "boolean", False, {"slug": slug, "label": label})], writing


@then(parsers.parse('method "{name}" is offered, and none of its options writes inputs'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    method = _find_method(lifecycle_context, name)
    assert method["is_offered"] is True, method
    assert not [held["name"] for held in method["options"] if held["writes_inputs"]], method


@then(parsers.parse('method "{name}" is not offered'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert _find_method(lifecycle_context, name)["is_offered"] is False


@then(parsers.parse('method "{name}" is described as "{description}"'))
def _(lifecycle_context: LifecycleContext, name: str, description: str) -> None:
    assert _find_method(lifecycle_context, name)["description"] == description


@then(parsers.parse('method "{name}" offers the options the solve options were read with'))
def _(
    lifecycle_context: LifecycleContext, solve_options_context: SolveOptionsContext, name: str
) -> None:
    assert solve_options_context.first is not None, "the solve options were not read"
    method = _find_method(lifecycle_context, name)
    assert method["options"] == solve_options_context.first.json()["items"]


def _list_option_groups(context: LifecycleContext, name: str) -> list[tuple[str, str]]:
    options = _find_method(context, name)["options"]
    assert options, f"method {name!r} offers no option"
    return [(option["group"]["slug"], option["group"]["label"]) for option in options]


@then(
    parsers.parse(
        'method "{name}" lists its options under the groups "{first}" labelled "{first_label}", '
        '"{second}" labelled "{second_label}" and "{third}" labelled "{third_label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    first: str,
    first_label: str,
    second: str,
    second_label: str,
    third: str,
    third_label: str,
) -> None:
    groups = set(_list_option_groups(lifecycle_context, name))
    assert groups == {(first, first_label), (second, second_label), (third, third_label)}, groups


@then(
    parsers.parse(
        'method "{name}" lists its options under two groups, "{first}" labelled '
        '"{first_label}" and "{second}" labelled "{second_label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    first: str,
    first_label: str,
    second: str,
    second_label: str,
) -> None:
    groups = set(_list_option_groups(lifecycle_context, name))
    assert groups == {(first, first_label), (second, second_label)}, groups


@then(
    parsers.parse('method "{name}" lists every option under the group "{slug}" labelled "{label}"')
)
def _(lifecycle_context: LifecycleContext, name: str, slug: str, label: str) -> None:
    groups = set(_list_option_groups(lifecycle_context, name))
    assert groups == {(slug, label)}, groups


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
