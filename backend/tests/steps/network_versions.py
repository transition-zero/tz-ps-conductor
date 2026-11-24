"""The steps here share ``lifecycle_context`` with api_lifecycle.py, as series_patch.py
does, and keep only the version ids a scenario names in ``versions_context``."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@dataclass
class VersionsContext:
    by_label: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def versions_context() -> VersionsContext:
    return VersionsContext()


def _versions_url(project: str, network: str) -> str:
    return f"{network_url(project, network)}/versions"


def _remember(context: VersionsContext, label: str, version_id: str) -> None:
    assert version_id, "no version to remember"
    context.by_label[label] = version_id


@when(
    parsers.parse(
        'the current version of network "{network}" of "{project}" is remembered as "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), network_url(project, network))
    _remember(versions_context, label, _body(lifecycle_context)["version_id"])


@when(parsers.parse('version "{label}" of network "{network}" of "{project}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    version_id = versions_context.by_label[label]
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{_versions_url(project, network)}/{version_id}"
    )


@then(parsers.parse('the version body is titled "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["title"] == title, body


@then(parsers.parse('the version body is described as "{description}"'))
def _(lifecycle_context: LifecycleContext, description: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["description"] == description, body


@then("the version body is described by its request note")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert re.fullmatch(r"request urn:uuid:[0-9a-f-]{36}", body["description"]), body
