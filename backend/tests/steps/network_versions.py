"""The steps here share ``lifecycle_context`` with api_lifecycle.py, as series_patch.py
does, and keep only the version ids a scenario names in ``versions_context``."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import NetworkKey, VersionId

from tests.steps.api_client import delete, get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_composer.dependencies import get_warehouse


@dataclass
class VersionsContext:
    by_label: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def versions_context() -> VersionsContext:
    return VersionsContext()


def _versions_url(project: str, network: str) -> str:
    return f"{network_url(project, network)}/versions"


def _listed_ids(context: LifecycleContext) -> list[str]:
    return [version["version_id"] for version in _body(context)["items"]]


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


@when(
    parsers.parse(
        'the first version of network "{network}" of "{project}" is remembered as "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _versions_url(project, network))
    _remember(versions_context, label, _listed_ids(lifecycle_context)[0])


@given(
    parsers.parse(
        'the current version of network "{network}" of "{project}" is set aside as "{label}"'
        " by a save from its parent"
    )
)
def _(versions_context: VersionsContext, network: str, project: str, label: str) -> None:
    """No route saves from an earlier version, so the branch is written below HTTP. Git
    makes the save current, which leaves the version it displaced with no child."""
    networks = get_warehouse().networks
    key = NetworkKey(project=project, name=network)
    current = networks.get_record(key).version
    assert current.parent_version_id is not None, current
    parent = networks.get_version(key, version_id=current.parent_version_id)
    networks.update(key, parent.network, "branch", parent_version_id=parent.version.version_id)
    _remember(versions_context, label, current.version_id)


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


@when(parsers.parse('version id "{version_id}" of network "{network}" of "{project}" is read'))
def _(lifecycle_context: LifecycleContext, version_id: str, network: str, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{_versions_url(project, network)}/{version_id}"
    )


@when(parsers.parse('version "{label}" of network "{network}" of "{project}" is deleted'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    version_id = versions_context.by_label[label]
    lifecycle_context.response = delete(
        _client(lifecycle_context), f"{_versions_url(project, network)}/{version_id}"
    )


@when(parsers.parse('every version of network "{network}" of "{project}" is listed'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _versions_url(project, network))


@when(parsers.parse('the versions of network "{network}" of "{project}" are listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, query: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{_versions_url(project, network)}?{query}"
    )


@when(
    parsers.parse('the versions of network "{network}" of "{project}" are listed by the run\'s id')
)
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context),
        f"{_versions_url(project, network)}?run_id={lifecycle_context.run_id}",
    )


@when(
    parsers.parse(
        'the versions of network "{network}" of "{project}" are listed by parent version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    parent = VersionId(versions_context.by_label[label])
    lifecycle_context.response = get(
        _client(lifecycle_context),
        f"{_versions_url(project, network)}?parent_version_id={parent}",
    )


@then(parsers.parse('the version body is version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body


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


@then(parsers.parse("the version listing holds {count:d} versions"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    assert len(_listed_ids(lifecycle_context)) == count, _body(lifecycle_context)


@then(parsers.parse("the version listing says history is kept: {kept}"))
def _(lifecycle_context: LifecycleContext, kept: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["keeps_history"] is {"yes": True, "no": False}[kept], body


@then(parsers.parse('the version listing does not name version "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    assert versions_context.by_label[label] not in _listed_ids(lifecycle_context)


@then("the version listing names only the version the run authored")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _listed_ids(lifecycle_context)
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["output_version_id"], run
    assert listed == [run["output_version_id"]], (listed, run)
