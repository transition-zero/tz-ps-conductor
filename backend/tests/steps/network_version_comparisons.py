from __future__ import annotations

import json
from typing import Any

import duckdb
import pytest
from pytest_bdd import parsers, then, when
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.support.api_client import get, network_url


def _compare_url(project: str, network: str) -> str:
    return f"{network_url(project, network)}/versions:compare"


def _compare(context: LifecycleContext, project: str, network: str, query: str) -> None:
    context.response = get(_client(context), f"{_compare_url(project, network)}?{query}")


@when("reading a series' values is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this read must read no series' values")

    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)


@when(
    parsers.parse(
        'versions "{from_label}" and "{to_label}" of network "{network}" of "{project}" '
        "are compared"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    from_label: str,
    to_label: str,
    network: str,
    project: str,
) -> None:
    by_label = versions_context.by_label
    _compare(
        lifecycle_context,
        project,
        network,
        f"from={by_label[from_label]}&to={by_label[to_label]}",
    )


@then(parsers.parse("the comparison of the {part} is"))
def _(lifecycle_context: LifecycleContext, part: str, docstring: str) -> None:
    body = _body(lifecycle_context)
    assert body[part] == json.loads(docstring), body[part]


@then(
    parsers.parse(
        "the comparison counts {added:d} added, {removed:d} removed and {changed:d} changed"
    )
)
def _(lifecycle_context: LifecycleContext, added: int, removed: int, changed: int) -> None:
    summary = _body(lifecycle_context)["summary"]
    assert summary == {"added": added, "removed": removed, "changed": changed}, summary
