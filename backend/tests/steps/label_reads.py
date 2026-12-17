from __future__ import annotations

import ast
import json
from collections.abc import Generator
from contextlib import ExitStack

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import build_client, network_url
from tests.steps.network_dimensions import ScenariosContext
from tests.steps.pypsa_stochastic_solve import StochasticSolveContext, _read_solved
from tests.support.held_values import normalise_held_value
from tests.support.label_reads import (
    list_column_means,
    list_column_members,
    list_column_values,
)
from tz_ps_conductor import Project
from tz_ps_conductor.component_columns import ComponentColumns


def _normalise(value: object) -> object:
    if isinstance(value, list):
        return [_normalise(held) for held in value]
    return normalise_held_value(value)


def _answer_of(context: ScenariosContext) -> object:
    assert not context.errors, context.errors
    return _normalise(context.result)


def _assert_equal(held: object, wanted: object) -> None:
    if isinstance(wanted, list):
        assert isinstance(held, list), held
        assert len(held) == len(wanted), held
        for held_item, wanted_item in zip(held, wanted, strict=True):
            _assert_equal(held_item, wanted_item)
    elif isinstance(wanted, dict):
        assert isinstance(held, dict), held
        assert sorted(held) == sorted(wanted), held
        for key, wanted_item in wanted.items():
            _assert_equal(held[key], wanted_item)
    elif isinstance(wanted, bool):
        assert held is wanted, held
    elif _is_numeric(wanted):
        assert type(held) is type(wanted), held
        assert held == pytest.approx(wanted, rel=1e-9, abs=1e-9)
    else:
        assert held == wanted


def _is_numeric(value: object) -> bool:
    if isinstance(value, tuple):
        return all(_is_numeric(held) for held in value)
    return isinstance(value, int | float) and not isinstance(value, bool)


@then(
    parsers.re(
        r"the scenarios call answers the members (?P<members>.+) of the solved "
        r'(?P<component_type>\w+) "(?P<name>[^"]+)"$'
    )
)
def label_reads_then_the_call_answers_the_members(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    members: str,
    component_type: str,
    name: str,
) -> None:
    component = _read_solved(stochastic_solve_context, component_type, name)
    wanted = [_normalise(component.find_value(member)) for member in members.split(", ")]
    assert None not in wanted, wanted
    _assert_equal(_answer_of(scenarios_context), wanted)


@then(parsers.parse("the scenarios call answers a first value of {expected:g}"))
def label_reads_then_the_first_value(scenarios_context: ScenariosContext, expected: float) -> None:
    answer = _answer_of(scenarios_context)
    assert isinstance(answer, list)
    assert answer[0] == pytest.approx(expected, rel=1e-6)


@then(parsers.re(r"the scenarios call answers (?P<expected>[\[(\dN'\"{].*)$"))
def label_reads_then_the_call_answers(scenarios_context: ScenariosContext, expected: str) -> None:
    _assert_equal(_answer_of(scenarios_context), eval(expected))  # noqa: S307 - text from the feature file


@then(
    parsers.parse(
        "the scenarios call answers the columns p_nom_opt and p of the solved generators, "
        'and the mean of p, as "{key}" holds them'
    )
)
def label_reads_then_the_result_columns(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    key: str,
) -> None:
    assert not scenarios_context.errors, scenarios_context.errors
    columns = scenarios_context.result
    assert isinstance(columns, ComponentColumns)
    solved = {
        name: _read_solved(stochastic_solve_context, "Generator", name) for name in ("gas", "solar")
    }
    capacities = {
        name: held.find_value(f"p_nom_opt[scenario={key}]") for name, held in solved.items()
    }
    dispatch = {name: held.find_value(f"p[scenario={key}]") for name, held in solved.items()}
    assert None not in capacities.values(), capacities
    _assert_equal(
        list_column_values(columns),
        {"p": dict.fromkeys(solved, "Series"), "p_nom_opt": capacities},
    )
    _assert_equal(
        list_column_means(columns),
        {f"{name}.p": float(values.mean()) for name, values in dispatch.items()},
    )


@then("the scenarios call names every solved generator as read from a member of p_nom_opt and p")
def label_reads_then_every_result_is_a_member(scenarios_context: ScenariosContext) -> None:
    columns = scenarios_context.result
    assert isinstance(columns, ComponentColumns)
    assert list_column_members(columns) == {"p": ("gas", "solar"), "p_nom_opt": ("gas", "solar")}


@then(parsers.parse('the scenarios call answers the dispatch of the solved generators in "{key}"'))
def label_reads_then_the_dispatch(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    key: str,
) -> None:
    dispatch = {
        name: _read_solved(stochastic_solve_context, "Generator", name)
        .find_value(f"p[scenario={key}]")
        .tolist()
        for name in ("gas", "solar")
    }
    _assert_equal(_answer_of(scenarios_context), {"generators": {"p": dispatch}})


@given("a read of the whole scenarios network fails")
def label_reads_given_no_whole_read(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_arguments: object, **_named: object) -> None:
        raise AssertionError("the request loaded the whole network, series included")

    monkeypatch.setattr(Project, "get_network", refuse)


@when(
    parsers.re(
        r"the scenarios network is requested over HTTP with (?P<method>GET|POST) (?P<path>\S+)"
        r"(?: (?P<body>\{.*\}))?(?: and If-None-Match: (?P<tag>\S+))?$"
    ),
    target_fixture="label_reads_response",
)
def label_reads_when_requested_over_http(
    scenarios_context: ScenariosContext,
    method: str,
    path: str,
    body: str | None,
    tag: str | None,
) -> Generator[Response]:
    project = Project.get(scenarios_context.project_name)
    assert scenarios_context.network is not None
    name = scenarios_context.network.name
    url = f"{network_url(project.name, name)}{path}"
    with ExitStack() as stack:
        client = build_client(stack)
        if method == "GET":
            response: Response = client.get(url, headers={"If-None-Match": tag} if tag else {})
        else:
            version = project.get_results_record(name).version.version_id
            response = client.post(url, json={**json.loads(body or "{}"), "version": version})
        yield response


@then(
    parsers.re(
        r"the HTTP request answers (?P<status>\d+) as (?P<media_type>\S+)"
        r'(?: with the problem "(?P<slug>[^"]+)"(?: naming (?P<names>.+))?)?$'
    )
)
def label_reads_then_the_request_answers(
    label_reads_response: Response,
    status: str,
    media_type: str,
    slug: str | None,
    names: str | None,
) -> None:
    assert label_reads_response.status_code == int(status), label_reads_response.text
    assert label_reads_response.headers["content-type"].split(";")[0] == media_type
    if slug is None:
        return
    problem = label_reads_response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    for named in ast.literal_eval(f"({names},)") if names else ():
        assert named in problem["detail"], problem
