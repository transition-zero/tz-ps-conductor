from __future__ import annotations

import ast
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, Framework, InvalidNetworkValuesError
from tz_ps_models.parameter import Parameter, ReferenceStrength, ValueKind
from tz_ps_runner import Runner

from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

RegisterStub = Callable[[str], Framework]
Unregister = Callable[[str], None]

_PYPSA_DOCUMENT = "PyPSA"


class _RecordingRunner:
    def __init__(self) -> None:
        self.submitted: list[object] = []

    def solve(self, *args: object, **kwargs: object) -> str:
        self.submitted.append((args, kwargs))
        return "run"


@dataclass
class _DocumentSpec:
    framework: str
    timesteps: tuple[str, ...]
    additions: list[tuple[str, str, dict[str, Any]]] = field(default_factory=list)
    series_overrides: list[tuple[str, str, str, tuple[float, ...]]] = field(default_factory=list)
    curve_overrides: list[tuple[str, str, str, tuple[float, ...], tuple[float, ...]]] = field(
        default_factory=list
    )


@dataclass
class ValidationContext:
    network: Network | None = None
    document: _DocumentSpec | None = None
    runner: _RecordingRunner = field(default_factory=_RecordingRunner)
    error: Exception | None = None


@pytest.fixture
def validation_context() -> ValidationContext:
    return ValidationContext()


def _network_of(context: ValidationContext) -> Network:
    assert context.network is not None
    return context.network


def _quoted(text: str) -> list[str]:
    return re.findall(r'"([^"]*)"', text)


def _parse_attributes(text: str) -> dict[str, Any]:
    call = ast.parse(f"f({text})", mode="eval").body
    assert isinstance(call, ast.Call)
    return {
        keyword.arg: ast.literal_eval(keyword.value) for keyword in call.keywords if keyword.arg
    }


def _labels(count: int) -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(count))


@given(parsers.re(r'a PyPSA network "(?P<name>[^"]+)" with (?P<count>\d+) timesteps$'))
def validation_given_a_network_with_timesteps(
    validation_context: ValidationContext, name: str, count: str
) -> None:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(_labels(int(count)))
    validation_context.network = network


@given(parsers.re(r'a PyPSA network "(?P<name>[^"]+)" with no timesteps$'))
def validation_given_a_network_without_timesteps(
    validation_context: ValidationContext, name: str
) -> None:
    validation_context.network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)


@given(
    parsers.re(
        r'a PyPSA network "(?P<name>[^"]+)" saved in project "(?P<project>[^"]+)" at version 1$'
    )
)
def validation_given_a_saved_network(
    validation_context: ValidationContext, name: str, project: str
) -> None:
    Project.create(project)
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = project
    network.add_component("Bus", "a")
    network.save(title="first")
    validation_context.network = network


@given(parsers.re(r'it holds (?P<kind>[A-Z]\w+) "(?P<name>[^"]+)"(?: with (?P<attributes>.+))?$'))
def validation_given_it_holds(
    validation_context: ValidationContext, kind: str, name: str, attributes: str | None
) -> None:
    _network_of(validation_context).add_component(kind, name, **_parse_attributes(attributes or ""))


@given(
    parsers.re(
        r'(?P<kind>[A-Z]\w+) "(?P<name>[^"]+)" with (?P<attributes>.+) has since been added$'
    )
)
def validation_given_since_added(
    validation_context: ValidationContext, kind: str, name: str, attributes: str
) -> None:
    _network_of(validation_context).add_component(kind, name, **_parse_attributes(attributes))


@given(parsers.re(r"it holds no (?P<kind>[A-Z]\w+) component$"))
def validation_given_it_holds_no(validation_context: ValidationContext, kind: str) -> None:
    assert _network_of(validation_context).list_components(kind) == []


@given(parsers.re(r"its timesteps have since been set to (?P<labels>.+)$"))
def validation_given_timesteps_set(validation_context: ValidationContext, labels: str) -> None:
    _network_of(validation_context).set_timesteps(_quoted(labels))


@given(
    parsers.re(
        r'(?P<kind>[A-Z]\w+) "(?P<name>[^"]+)" has a (?P<attribute>\w+) curve through '
        r"(?P<points>.+)$"
    )
)
def validation_given_a_curve(
    validation_context: ValidationContext, kind: str, name: str, attribute: str, points: str
) -> None:
    curve = dict(ast.literal_eval("[" + points.replace(" and ", ", ") + "]"))
    _network_of(validation_context).get_component_handle(kind, name).set_curve(**{attribute: curve})


@given(parsers.re(r"a PyPSA document with (?P<count>\d+) timesteps$"))
def validation_given_a_pypsa_document(validation_context: ValidationContext, count: str) -> None:
    validation_context.document = _DocumentSpec(
        framework=tz_ps_pypsa.FRAMEWORK_NAME, timesteps=_labels(int(count))
    )


@given(parsers.re(r"a PyPSA document with the timesteps (?P<labels>\"[^$]+)$"))
def validation_given_a_pypsa_document_with_labels(
    validation_context: ValidationContext, labels: str
) -> None:
    validation_context.document = _DocumentSpec(
        framework=tz_ps_pypsa.FRAMEWORK_NAME, timesteps=tuple(_quoted(labels))
    )


@given(
    parsers.re(
        r'a document on framework "(?P<framework>[^"]+)" with the timesteps (?P<labels>"[^$]+)$'
    )
)
def validation_given_a_document_with_labels(
    validation_context: ValidationContext, framework: str, labels: str
) -> None:
    validation_context.document = _DocumentSpec(
        framework=framework, timesteps=tuple(_quoted(labels))
    )


@given(parsers.re(r'a document on framework "(?P<framework>[^"]+)" with (?P<count>\d+) timesteps$'))
def validation_given_a_document_with_count(
    validation_context: ValidationContext, framework: str, count: str
) -> None:
    validation_context.document = _DocumentSpec(framework=framework, timesteps=_labels(int(count)))


def _document_of(context: ValidationContext) -> _DocumentSpec:
    assert context.document is not None
    return context.document


@given(
    parsers.re(
        r'the document\'s (?P<kind>[A-Z]\w+) "(?P<name>[^"]+)" holds (?P<attribute>\w+) '
        r"as a series of "
        r"(?P<values>\[.+\])$"
    )
)
def validation_given_a_document_series(
    validation_context: ValidationContext, kind: str, name: str, attribute: str, values: str
) -> None:
    _document_of(validation_context).series_overrides.append(
        (kind, name, attribute, tuple(ast.literal_eval(values)))
    )


@given(
    parsers.re(
        r'the document\'s (?P<kind>[A-Z]\w+) "(?P<name>[^"]+)" holds a (?P<attribute>\w+) curve '
        r"through (?P<points>.+)$"
    )
)
def validation_given_a_document_curve(
    validation_context: ValidationContext, kind: str, name: str, attribute: str, points: str
) -> None:
    pairs = ast.literal_eval("[" + points.replace(" and ", ", ") + "]")
    _document_of(validation_context).curve_overrides.append(
        (
            kind,
            name,
            attribute,
            tuple(float(x) for x, _ in pairs),
            tuple(float(y) for _, y in pairs),
        )
    )


@given(
    parsers.re(
        r'the document holds (?P<kind>[A-Z]\w+) "(?P<name>[^"]+)"(?: with (?P<attributes>.+))?$'
    )
)
def validation_given_a_document_component(
    validation_context: ValidationContext, kind: str, name: str, attributes: str | None
) -> None:
    _document_of(validation_context).additions.append(
        (kind, name, _parse_attributes(attributes or ""))
    )


@given(parsers.parse('no framework named "{name}" is registered'))
def validation_given_not_registered(unregister_framework: Unregister, name: str) -> None:
    unregister_framework(name)
    assert not Framework.is_registered(name)


@given("the document is read through parse_model")
def validation_given_the_document_is_read(
    validation_context: ValidationContext,
    register_stub_framework: RegisterStub,
    unregister_framework: Unregister,
) -> None:
    document = _document_of(validation_context)
    registered = Framework.is_registered(document.framework)
    framework: str | Framework = document.framework
    if not registered:
        framework = register_stub_framework(document.framework)
    # A list is written as a parameter after the add, not through it: the add refuses a
    # series of the wrong length, and the timesteps cannot change once a series is held.
    builder = Network(name="doc", framework=framework)
    builder.set_timesteps(document.timesteps)
    series = list(document.series_overrides)
    for kind, name, attributes in document.additions:
        scalars = {key: value for key, value in attributes.items() if not isinstance(value, list)}
        builder.add_component(kind, name, **scalars)
        series += [
            (kind, name, key, tuple(value))
            for key, value in attributes.items()
            if isinstance(value, list)
        ]
    for kind, name, attribute, values in series:
        component = builder.model.find_component(ComponentKey(component_type=kind, name=name))
        assert component is not None
        component.set_parameter(
            Parameter(attribute=attribute, values=values), check_capability=False
        )
    for kind, name, attribute, x_values, values in document.curve_overrides:
        component = builder.model.find_component(ComponentKey(component_type=kind, name=name))
        assert component is not None
        component.set_parameter(
            Parameter(
                attribute=attribute,
                value_kind=ValueKind.CURVE,
                x_values=x_values,
                values=values,
            ),
            check_capability=False,
        )
    dumped = builder.model_dump()
    if not registered:
        unregister_framework(document.framework)
        assert not Framework.is_registered(document.framework)
    validation_context.network = Network.parse_model(dumped)


@when("validate() runs")
def validation_when_validated(validation_context: ValidationContext) -> None:
    network = _network_of(validation_context)
    try:
        network.validate()
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        validation_context.error = error


@when(parsers.re(r"(?P<call>save\(title=\"x\"\)|solve\(\)) runs$"))
def validation_when_saved_or_solved(validation_context: ValidationContext, call: str) -> None:
    network = _network_of(validation_context)
    try:
        if call.startswith("save"):
            network.save(title="x")
        else:
            network.solve(runner=cast(Runner, validation_context.runner))
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        validation_context.error = error


@then("the call raises nothing")
def validation_then_nothing_raised(validation_context: ValidationContext) -> None:
    assert validation_context.error is None, repr(validation_context.error)


@then("the call raises InvalidNetworkValuesError")
def validation_then_refused(validation_context: ValidationContext) -> None:
    assert type(validation_context.error) is InvalidNetworkValuesError, repr(
        validation_context.error
    )


def _problems(context: ValidationContext) -> tuple[Any, ...]:
    assert isinstance(context.error, InvalidNetworkValuesError)
    return tuple(context.error.problems)


@then(
    parsers.re(
        r'the error holds a problem located at "(?P<location>[^"]+)"'
        r"(?: whose message names (?P<fragments>.+))?$"
    )
)
def validation_then_the_error_holds_a_problem(
    validation_context: ValidationContext, location: str, fragments: str | None
) -> None:
    matching = [
        problem for problem in _problems(validation_context) if problem.location == location
    ]
    assert matching, _problems(validation_context)
    for fragment in _quoted(fragments or ""):
        assert any(fragment in problem.message for problem in matching), (fragment, matching)


@then(parsers.re(r'no problem message names "(?P<fragment>[^"]+)"$'))
def validation_then_no_message_names(validation_context: ValidationContext, fragment: str) -> None:
    assert not [p for p in _problems(validation_context) if fragment in p.message]


@then(parsers.re(r"the error holds (?P<count>\d+) problems?$"))
def validation_then_the_error_holds(validation_context: ValidationContext, count: str) -> None:
    assert len(_problems(validation_context)) == int(count)


@then(
    parsers.re(
        r"the error holds (?P<count>\d+) problems, each located at \"(?P<location>[^\"]+)\"$"
    )
)
def validation_then_the_error_holds_each_at(
    validation_context: ValidationContext, count: str, location: str
) -> None:
    assert [problem.location for problem in _problems(validation_context)] == [location] * int(
        count
    )


@then(parsers.re(r"their messages say, in this order, (?P<fragments>.+)$"))
def validation_then_their_messages_say(
    validation_context: ValidationContext, fragments: str
) -> None:
    problems = _problems(validation_context)
    expected = _quoted(fragments)
    assert len(problems) == len(expected)
    for problem, fragment in zip(problems, expected, strict=True):
        assert fragment in problem.message, (fragment, problem)


@then(parsers.re(r"the problems are located, in this order, at (?P<locations>.+)$"))
def validation_then_the_problems_are_located(
    validation_context: ValidationContext, locations: str
) -> None:
    assert [problem.location for problem in _problems(validation_context)] == _quoted(locations)


@then(parsers.re(r"list_unresolved_references\(\) answers nothing$"))
def validation_then_no_references(validation_context: ValidationContext) -> None:
    assert _network_of(validation_context).list_unresolved_references() == []


@then(
    parsers.re(
        r"list_unresolved_references\(\) answers one advisory reference, "
        r'located at "(?P<location>[^"]+)"$'
    )
)
def validation_then_one_advisory_reference(
    validation_context: ValidationContext, location: str
) -> None:
    (reference,) = _network_of(validation_context).list_unresolved_references()
    assert reference.location == location
    assert reference.strength is ReferenceStrength.ADVISORY


@then(
    parsers.re(
        r'network "(?P<name>[^"]+)" in project "(?P<project>[^"]+)" still has '
        r"(?P<count>\d+) version$"
    )
)
def validation_then_the_versions_are_unchanged(name: str, project: str, count: str) -> None:
    assert len(Project.get(project).list_versions(name)) == int(count)


@then("no run is submitted")
def validation_then_no_run(validation_context: ValidationContext) -> None:
    assert validation_context.runner.submitted == []
