from __future__ import annotations

import json
from collections.abc import Generator
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import build_client, network_url
from tests.steps.label_reads import _assert_equal
from tests.steps.network_dimensions import ScenariosContext
from tests.steps.pypsa_stochastic_solve import StochasticSolveContext, _read_solved
from tests.support.held_values import normalise_held_value
from tz_ps_conductor import Project

_READ = r"(?P<method>GET|POST) (?P<path>\S+)(?: (?P<body>\{.*\}))?"


@dataclass
class LabelHttpContext:
    sent_tag: str | None = None


@pytest.fixture
def label_http_context() -> LabelHttpContext:
    return LabelHttpContext()


def _build_url(
    scenarios_context: ScenariosContext, solve_context: StochasticSolveContext, path: str
) -> str:
    if path.startswith("/runs/"):
        assert solve_context.run is not None
        return "/api" + path.replace("{run}", solve_context.run.run_id)
    assert scenarios_context.network is not None
    return network_url(scenarios_context.project_name, scenarios_context.network.name) + path


def _send(
    client: TestClient,
    scenarios_context: ScenariosContext,
    solve_context: StochasticSolveContext,
    method: str,
    path: str,
    body: str | None = None,
    tag: str | None = None,
) -> Response:
    url = _build_url(scenarios_context, solve_context, path)
    if method == "GET":
        response: Response = client.get(url, headers={"If-None-Match": tag} if tag else {})
        return response
    assert scenarios_context.network is not None
    record = Project.get(scenarios_context.project_name).get_network_record(
        scenarios_context.network.name
    )
    response = client.post(
        url, json={**json.loads(body or "{}"), "version": record.version.version_id}
    )
    return response


@when(
    parsers.re(
        rf"the label read {_READ} is requested(?: with If-None-Match: (?P<tag>\S+))?$",
    ),
    target_fixture="label_reads_response",
)
def label_http_when_requested(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    method: str,
    path: str,
    body: str | None,
    tag: str | None,
) -> Generator[Response]:
    with ExitStack() as stack:
        client = build_client(stack)
        yield _send(client, scenarios_context, stochastic_solve_context, method, path, body, tag)


@when(
    parsers.re(
        r"the label read GET (?P<path>\S+) is requested with the ETag of GET (?P<other>\S+)$"
    ),
    target_fixture="label_reads_response",
)
def label_http_when_requested_with_the_tag_of_another(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    label_http_context: LabelHttpContext,
    path: str,
    other: str,
) -> Generator[Response]:
    with ExitStack() as stack:
        client = build_client(stack)
        first = _send(client, scenarios_context, stochastic_solve_context, "GET", other)
        assert first.status_code == 200, first.text
        label_http_context.sent_tag = first.headers["ETag"]
        yield _send(
            client,
            scenarios_context,
            stochastic_solve_context,
            "GET",
            path,
            tag=label_http_context.sent_tag,
        )


@when(
    parsers.re(
        r"the label read GET (?P<path>\S+) is requested with a validator "
        r"the server takes as current$"
    ),
    target_fixture="label_reads_response",
)
def label_http_when_requested_with_a_forged_tag(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> Generator[Response]:
    # No client can hold the validator of a read the server refuses, so the comparison
    # itself is made to answer that the tag is current.
    monkeypatch.setattr("tz_ps_http.routes._is_unchanged", lambda etag, offered: True)
    with ExitStack() as stack:
        client = build_client(stack)
        yield _send(
            client, scenarios_context, stochastic_solve_context, "GET", path, tag='"forged"'
        )


def _read_from(response: Response, read: str) -> object:
    is_json = response.headers["content-type"].split(";")[0].endswith("json")
    namespace: dict[str, Any] = (
        {"body": response.json()} if is_json else {"rows": response.text.split("\r\n")}
    )
    return eval(read, namespace)  # noqa: S307 - text from the feature file


@then(
    parsers.re(
        r"the HTTP body answers (?P<read>.+?) as (?P<expected>(?:[\[{(\d'\"-]|None|True|False).*)$"
    )
)
def label_http_then_the_body_answers(
    label_reads_response: Response, read: str, expected: str
) -> None:
    _assert_equal(_read_from(label_reads_response, read), eval(expected))  # noqa: S307 - text from the feature file


@then(
    parsers.re(
        r"the HTTP body answers (?P<read>.+?) as (?P<greatest>the greatest of what )?the solved "
        r'(?:generators hold(?: of)?|generator "(?P<name>\w+)" holds) '
        r'(?P<attribute>\w+) in "(?P<key>\w+)"$'
    )
)
def label_http_then_the_body_answers_the_solved_values(
    label_reads_response: Response,
    stochastic_solve_context: StochasticSolveContext,
    read: str,
    greatest: str | None,
    name: str | None,
    attribute: str,
    key: str,
) -> None:
    wanted: dict[str, object] = {}
    for generator in (name,) if name else ("gas", "solar"):
        solved = _read_solved(stochastic_solve_context, "Generator", generator)
        held = normalise_held_value(solved.find_value(f"{attribute}[scenario={key}]"))
        assert held is not None, (generator, attribute, key)
        if greatest:
            assert isinstance(held, tuple), held
            wanted[generator] = float(max(held))
        else:
            wanted[generator] = list(held) if isinstance(held, tuple) else held
    _assert_equal(_read_from(label_reads_response, read), wanted)


@then("the HTTP request carries another ETag than the one it sent")
def label_http_then_another_tag(
    label_reads_response: Response, label_http_context: LabelHttpContext
) -> None:
    assert label_http_context.sent_tag is not None
    assert label_reads_response.headers["ETag"] != label_http_context.sent_tag


@then("the HTTP request answers 304")
def label_http_then_unchanged(label_reads_response: Response) -> None:
    assert label_reads_response.status_code == 304, label_reads_response.text
