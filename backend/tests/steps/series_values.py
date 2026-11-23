from __future__ import annotations

import ast
import re
from dataclasses import dataclass, field
from typing import Any

import pandas as pd
import pytest
import tz_ps_models.errors as models_errors
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.network import Network

_ERRORS: dict[str, type[Exception]] = {
    "ValueCountError": models_errors.ValueCountError,
    "ValueShapeError": models_errors.ValueShapeError,
    "InvalidComponentAttributesError": InvalidComponentAttributesError,
}


@dataclass
class SeriesValuesContext:
    network: Network | None = None
    names: dict[str, Any] = field(default_factory=dict)
    errors: list[Exception] = field(default_factory=list)


@pytest.fixture
def series_values_context() -> SeriesValuesContext:
    return SeriesValuesContext()


def _network_of(context: SeriesValuesContext) -> Network:
    assert context.network is not None
    return context.network


def _quoted(text: str) -> list[str]:
    return re.findall(r'"([^"]*)"', text)


def _model_class(kind: str) -> Any:
    return getattr(tz_ps_pypsa.models, kind.capitalize())


@given(parsers.parse('a series network "{name}" with no timesteps'))
def series_given_no_timesteps(series_values_context: SeriesValuesContext, name: str) -> None:
    series_values_context.network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)


@given(parsers.re(r'a series network "(?P<name>[^"]+)" with the timesteps (?P<labels>.+)$'))
def series_given_labelled_timesteps(
    series_values_context: SeriesValuesContext, name: str, labels: str
) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(_quoted(labels))
    series_values_context.network = network


@given(
    parsers.re(
        r'a series network "(?P<name>[^"]+)" whose timesteps were set from (?P<index>pd\..+)$'
    )
)
def series_given_timesteps_from(
    series_values_context: SeriesValuesContext, name: str, index: str
) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(eval(index, {"pd": pd}))  # noqa: S307 - text from the feature file
    series_values_context.network = network
    series_values_context.names["range"] = eval(index, {"pd": pd})  # noqa: S307


@given(parsers.parse('the series network holds bus "{name}"'))
def series_given_a_bus(series_values_context: SeriesValuesContext, name: str) -> None:
    _network_of(series_values_context).add_component("Bus", name)


@given(parsers.re(r'the series network holds (?P<kind>\w+) "(?P<name>[^"]+)" with (?P<attrs>.+)$'))
def series_given_a_component(
    series_values_context: SeriesValuesContext, kind: str, name: str, attrs: str
) -> None:
    attributes = eval(f"dict({attrs})")  # noqa: S307 - text from the feature file
    _network_of(series_values_context).add_component(_model_class(kind)(name=name, **attributes))


@given(parsers.re(r"the series setup (?P<code>.+) has run$"))
def series_given_a_setup(series_values_context: SeriesValuesContext, code: str) -> None:
    exec(code, {"net": _network_of(series_values_context)})  # noqa: S102 - text from the feature file


@given(parsers.re(r"a series (?P<name>\w+) of (?P<values>\[.+\]) indexed by that same range$"))
def series_given_a_series(
    series_values_context: SeriesValuesContext, name: str, values: str
) -> None:
    series_values_context.names[name] = pd.Series(
        ast.literal_eval(values), index=series_values_context.names["range"]
    )


@when(parsers.re(r"the series call (?P<call>.+) runs$"))
def series_when_the_call_runs(series_values_context: SeriesValuesContext, call: str) -> None:
    namespace = {"net": _network_of(series_values_context), "pd": pd, **series_values_context.names}
    try:
        eval(call, namespace)  # noqa: S307 - text from the feature file
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        series_values_context.errors.append(error)


@then(parsers.re(r"the series call is refused with (?P<error_name>\w+) naming (?P<names>.+)$"))
def series_then_the_call_is_refused(
    series_values_context: SeriesValuesContext, error_name: str, names: str
) -> None:
    assert len(series_values_context.errors) == 1, series_values_context.errors
    error = series_values_context.errors[0]
    assert type(error) is _ERRORS[error_name], error
    for fragment in _quoted(names):
        assert fragment in str(error), (fragment, str(error))


@then("the series call's error does not mention the timesteps")
def series_then_the_error_names_no_timesteps(series_values_context: SeriesValuesContext) -> None:
    (error,) = series_values_context.errors
    assert "timestep" not in str(error), str(error)


@then("the series call's error does not mention the index")
def series_then_the_error_names_no_index(series_values_context: SeriesValuesContext) -> None:
    (error,) = series_values_context.errors
    assert "index" not in str(error), str(error)


@then(parsers.re(r"the refused series attributes are exactly (?P<names>.+)$"))
def series_then_every_refusal_is_named(
    series_values_context: SeriesValuesContext, names: str
) -> None:
    (error,) = series_values_context.errors
    assert isinstance(error, models_errors.ValueShapeError)
    assert {failure.attribute for failure in error.failures} == set(_quoted(names))


@then(parsers.parse('the series network holds no {kind} "{name}"'))
def series_then_the_network_holds_no(
    series_values_context: SeriesValuesContext, kind: str, name: str
) -> None:
    assert _network_of(series_values_context).find_component(kind.capitalize(), name) is None


@then(parsers.re(r'the series network holds (?!no )(?P<kind>\w+) "(?P<name>[^"]+)"$'))
def series_then_the_network_holds(
    series_values_context: SeriesValuesContext, kind: str, name: str
) -> None:
    assert series_values_context.errors == [], series_values_context.errors
    assert _network_of(series_values_context).find_component(kind.capitalize(), name) is not None


@then(parsers.re(r"the series network keeps the timesteps (?P<labels>.+)$"))
def series_then_the_timesteps_are_kept(
    series_values_context: SeriesValuesContext, labels: str
) -> None:
    assert series_values_context.errors == [], series_values_context.errors
    assert _network_of(series_values_context).timesteps == tuple(_quoted(labels))


@then(
    parsers.re(
        r"the series network's (?P<kind>\w+) \"(?P<name>[^\"]+)\" "
        r"has find_value\(\"(?P<attribute>\w+)\"\) answering (?P<value>.+)$"
    )
)
def series_then_find_value_answers(
    series_values_context: SeriesValuesContext, kind: str, name: str, attribute: str, value: str
) -> None:
    assert series_values_context.errors == [] or len(series_values_context.errors) == 1
    held = _network_of(series_values_context).find_component(kind.capitalize(), name)
    assert held is not None
    assert normalise_held_value(held.find_value(attribute)) == ast.literal_eval(value)
