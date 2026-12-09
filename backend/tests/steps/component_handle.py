from __future__ import annotations

import ast
import math
import re
from dataclasses import dataclass, field
from typing import Any

import pandas as pd
import pytest
import tz_ps_models.errors as models_errors
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import NetworkStatus, Parameter
from tz_ps_models.parameter import ValueKind
from tz_ps_pypsa import models

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.errors import ComponentNotFoundError
from tz_ps_conductor.network import Network

_ERRORS: dict[str, type[Exception]] = {
    "ComponentNotFoundError": ComponentNotFoundError,
    "ValueShapeError": models_errors.ValueShapeError,
}


@dataclass
class HandleContext:
    network: Network | None = None
    handle: Any = None
    result: object = None
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def handle_context() -> HandleContext:
    return HandleContext()


def _network_of(context: HandleContext) -> Network:
    assert context.network is not None
    return context.network


def _handle_of(context: HandleContext) -> Any:
    held = context.handle if context.handle is not None else context.result
    assert held is not None, context.errors
    return held


def _component_of(context: HandleContext) -> Any:
    return _handle_of(context).component


def _quoted(text: str) -> list[str]:
    return re.findall(r'"([^"]*)"', text)


def _model_class(component_type: str) -> Any:
    return getattr(models, component_type.capitalize())


def _curve_through(points: str) -> dict[float, float]:
    return {float(x): float(y) for x, y in re.findall(r"\(([-\d.]+), ([-\d.]+)\)", points)}


@given(parsers.parse('a handle network "{name}"'))
def handle_given_a_network(handle_context: HandleContext, name: str) -> None:
    handle_context.network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)


@given(parsers.parse("the handle network has {count:d} timesteps"))
def handle_given_timesteps(handle_context: HandleContext, count: int) -> None:
    _network_of(handle_context).set_timesteps([f"t{i}" for i in range(count)])


@given(
    parsers.re(r'the handle network holds (?P<kind>\w+) "(?P<name>[^"]+)"(?: with (?P<attrs>.+))?$')
)
def handle_given_a_component(
    handle_context: HandleContext, kind: str, name: str, attrs: str | None
) -> None:
    attributes = eval(f"dict({attrs or ''})")  # noqa: S307 - text from the feature file
    _network_of(handle_context).add_component(_model_class(kind)(name=name, **attributes))


@given(
    parsers.parse(
        "the handle network holds the results of a successful solve "
        'with a p_nom_opt of {value:g} on generator "{name}"'
    )
)
def handle_given_results(handle_context: HandleContext, value: float, name: str) -> None:
    network = _network_of(handle_context)
    generator = network.find_component("Generator", name)
    assert generator is not None
    generator.set_parameter(
        Parameter(attribute="p_nom_opt", value_kind=ValueKind.CONSTANT, values=(value,)),
        check_capability=False,
    )
    network.model.status = NetworkStatus.SUCCEEDED


@given(parsers.re(r"the handle network has since run (?P<call>\w+\(.*\))$"))
def handle_given_a_call_since(handle_context: HandleContext, call: str) -> None:
    eval(f"net.{call}", {"net": _network_of(handle_context)})  # noqa: S307 - text from the feature file


@given(parsers.parse('a handle to {kind} "{name}"'))
def handle_given_a_handle(handle_context: HandleContext, kind: str, name: str) -> None:
    handle_context.handle = _network_of(handle_context).get_component_handle(
        kind.capitalize(), name
    )


@when(parsers.re(r"the handle call (?P<call>.+) is made$"))
def handle_when_the_call_is_made(handle_context: HandleContext, call: str) -> None:
    namespace = {
        "net": _network_of(handle_context),
        "handle": handle_context.handle,
        "pd": pd,
        "math": math,
    }
    try:
        handle_context.result = eval(call, namespace)  # noqa: S307 - text from the feature file
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        handle_context.errors.append(error)


@then(parsers.re(r"the edit is refused with (?P<error_name>\w+)(?: naming (?P<names>.+))?$"))
def handle_then_the_edit_is_refused(
    handle_context: HandleContext, error_name: str, names: str | None
) -> None:
    assert len(handle_context.errors) == 1, handle_context.errors
    error = handle_context.errors[0]
    assert type(error) is _ERRORS[error_name]
    for name in _quoted(names or ""):
        assert name in str(error)


@then(parsers.re(r"the refused attributes are exactly (?P<names>.+)$"))
def handle_then_every_refusal_is_named(handle_context: HandleContext, names: str) -> None:
    (error,) = handle_context.errors
    assert isinstance(error, models_errors.ValueShapeError)
    assert {failure.attribute for failure in error.failures} == set(_quoted(names))


@then("the edit raised nothing and returned the handle")
def handle_then_the_edit_returned_the_handle(handle_context: HandleContext) -> None:
    assert handle_context.errors == []
    assert handle_context.result is handle_context.handle


@then(parsers.parse('the handle\'s component is the {kind} "{name}" that the network holds'))
def handle_then_the_component_is_held(handle_context: HandleContext, kind: str, name: str) -> None:
    assert handle_context.errors == [], handle_context.errors
    held = _network_of(handle_context).find_component(kind.capitalize(), name)
    assert held is not None
    assert _component_of(handle_context) is held


@then(parsers.parse('the chain\'s result is a handle to {kind} "{name}"'))
def handle_then_the_chain_returned_a_handle(
    handle_context: HandleContext, kind: str, name: str
) -> None:
    assert handle_context.errors == [], handle_context.errors
    held = _network_of(handle_context).find_component(kind.capitalize(), name)
    assert _component_of(handle_context) is held


@then(parsers.re(r"(?:that|the handle's) component has a (?P<attribute>\w+) of (?P<value>.+)$"))
def handle_then_the_component_has(
    handle_context: HandleContext, attribute: str, value: str
) -> None:
    assert handle_context.errors == [], handle_context.errors
    assert getattr(_component_of(handle_context), attribute) == ast.literal_eval(value)


@then(parsers.parse('the handle\'s component holds no attribute "{attribute}"'))
def handle_then_the_component_lacks(handle_context: HandleContext, attribute: str) -> None:
    component = _component_of(handle_context)
    assert attribute not in component.model_dump()
    assert getattr(component, attribute, None) is None


@then(parsers.re(r"the component's (?P<attribute>\w+) field reads None$"))
def handle_then_the_field_reads_none(handle_context: HandleContext, attribute: str) -> None:
    assert getattr(_component_of(handle_context), attribute) is None


@then(parsers.re(r'the handle\'s find_value\("(?P<attribute>\w+)"\) answers (?P<value>.+)$'))
def handle_then_find_value_answers(
    handle_context: HandleContext, attribute: str, value: str
) -> None:
    assert handle_context.errors == [] or len(handle_context.errors) == 1
    held = _handle_of(handle_context).find_value(attribute)
    assert normalise_held_value(held) == ast.literal_eval(value)


@then(
    parsers.re(
        r'the handle\'s find_curve\("(?P<attribute>\w+)"\) answers '
        r"(?P<answer>None|a curve through .+)$"
    )
)
def handle_then_find_curve_answers(
    handle_context: HandleContext, attribute: str, answer: str
) -> None:
    curve = _handle_of(handle_context).find_curve(attribute)
    assert curve == (None if answer == "None" else _curve_through(answer))


@then(parsers.re(r"the handle call answered (?P<answer>None|a curve through .+)$"))
def handle_then_the_call_answered(handle_context: HandleContext, answer: str) -> None:
    assert handle_context.errors == [], handle_context.errors
    assert handle_context.result == (None if answer == "None" else _curve_through(answer))


@then(parsers.parse('the handle network holds no {kind} "{name}"'))
def handle_then_the_network_holds_no(handle_context: HandleContext, kind: str, name: str) -> None:
    assert _network_of(handle_context).find_component(kind.capitalize(), name) is None


@then(
    parsers.re(
        r"the handle network's (?P<kind>\w+) \"(?P<name>[^\"]+)\" "
        r"has (?P<attribute>\w+) = (?P<value>.+)$"
    )
)
def handle_then_the_network_component_has(
    handle_context: HandleContext, kind: str, name: str, attribute: str, value: str
) -> None:
    held = _network_of(handle_context).find_component(kind.capitalize(), name)
    assert held is not None
    assert getattr(held, attribute) == ast.literal_eval(value)


@then("the handle network's status reads not_run")
def handle_then_the_status_reads_not_run(handle_context: HandleContext) -> None:
    assert handle_context.errors == [], handle_context.errors
    assert _network_of(handle_context).model.status is NetworkStatus.NOT_RUN


@then(parsers.parse('the handle network\'s generator "{name}" holds no p_nom_opt'))
def handle_then_the_generator_holds_no_output(handle_context: HandleContext, name: str) -> None:
    held = _network_of(handle_context).find_component("Generator", name)
    assert held is not None
    assert held.find_value("p_nom_opt") is None
