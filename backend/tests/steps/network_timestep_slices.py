from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.steps.series_reads import SeriesReadContext


@dataclass
class SliceContext:
    keep: list[str] = field(default_factory=list)


@pytest.fixture
def slice_context() -> SliceContext:
    return SliceContext()


def _slice_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/timesteps:slice"


def _build_keep(selection: str, timesteps: list[str]) -> list[str]:
    if selection == "every third label":
        return timesteps[::3]
    skipped = re.fullmatch(r'every label but "([^"]+)" and "([^"]+)"', selection)
    if skipped is not None:
        return [label for label in timesteps if label not in skipped.groups()]
    keep: list[str] = json.loads(selection)
    return keep


@when(
    parsers.re(
        r"the timesteps of the network are sliced to keep (?P<selection>.+?)"
        r'(?: if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    series_read_context: SeriesReadContext,
    versions_context: VersionsContext,
    slice_context: SliceContext,
    selection: str,
    label: str | None,
) -> None:
    slice_context.keep = _build_keep(selection, series_read_context.timesteps)
    headers = {} if label is None else {"If-Match": f'"{versions_context.by_label[label]}"'}
    lifecycle_context.response = _client(lifecycle_context).post(
        _slice_url(), json={"keep": slice_context.keep}, headers=headers
    )


@when(
    parsers.re(
        r'the timesteps of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" are sliced '
        r"to keep (?P<keep>\[.*\])$"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, keep: str) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context), _slice_url(project, network), {"keep": json.loads(keep)}
    )


@when(parsers.parse("the timesteps of the network are sent the slice {body}"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    lifecycle_context.response = post(_client(lifecycle_context), _slice_url(), json.loads(body))


@when("the results of the version the run authored are fetched by version")
def _(lifecycle_context: LifecycleContext) -> None:
    client = _client(lifecycle_context)
    run = get(client, f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["output_version_id"], run
    lifecycle_context.response = get(
        client, f"{network_url()}/results?version={run['output_version_id']}"
    )


@then(parsers.parse('the body reports status "{status}"'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    assert _body(lifecycle_context)["status"] == status, _body(lifecycle_context)


@then("the read holds every series as written, cut to the kept timesteps")
def _(
    lifecycle_context: LifecycleContext,
    series_read_context: SeriesReadContext,
    slice_context: SliceContext,
) -> None:
    positions = [series_read_context.timesteps.index(label) for label in slice_context.keep]
    expected: dict[str, Any] = {
        token: {
            attribute: {
                name: [values[position] for position in positions]
                for name, values in by_name.items()
            }
            for attribute, by_name in by_attribute.items()
        }
        for token, by_attribute in series_read_context.written.items()
    }
    assert _body(lifecycle_context)["series"] == expected


@then("the read's timesteps are the kept labels")
def _(lifecycle_context: LifecycleContext, slice_context: SliceContext) -> None:
    assert _body(lifecycle_context)["timesteps"] == slice_context.keep


@then(parsers.parse('the version "{label}" is the child of the version that was remembered'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body
    assert body["parent_version_id"] == lifecycle_context.version_id, body


@then(parsers.parse('the refusal is located at "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    body = _body(lifecycle_context)
    assert [error["location"] for error in body["errors"]] == [location], body
