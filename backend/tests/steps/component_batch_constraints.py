from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import CustomConstraint, VersionId

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.network_versions import VersionsContext
from tz_ps_conductor import Project

_CONSTRAINTS_LAND_BEFORE_THE_BATCH = parsers.re(
    r'the constraints of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" become '
    r"(?P<constraints>\[.*\]) just before the next batch writes$"
)

_DELETE_LANDS_BEFORE_THE_BATCH = parsers.re(
    r'generator "(?P<generator>[^"]+)" of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" is '
    r"deleted just before the next batch writes$"
)


def _land_before_the_next_write(
    monkeypatch: pytest.MonkeyPatch, land: Callable[[], object]
) -> None:
    pending = [True]

    def land_once() -> None:
        if pending:
            pending.clear()
            land()

    for method in ("update_components", "write_series"):
        original = getattr(Project, method)

        def write(self: Project, *args: Any, __original: Any = original, **kwargs: Any) -> Any:
            land_once()
            return __original(self, *args, **kwargs)

        monkeypatch.setattr(Project, method, write)


@given(_CONSTRAINTS_LAND_BEFORE_THE_BATCH)
@when(_CONSTRAINTS_LAND_BEFORE_THE_BATCH)
def _(monkeypatch: pytest.MonkeyPatch, project: str, network: str, constraints: str) -> None:
    theirs = [CustomConstraint.model_validate(held) for held in json.loads(constraints)]
    _land_before_the_next_write(
        monkeypatch,
        lambda: Project.get(project).update_constraints(network, theirs, title="theirs"),
    )


@given(_DELETE_LANDS_BEFORE_THE_BATCH)
@when(_DELETE_LANDS_BEFORE_THE_BATCH)
def _(monkeypatch: pytest.MonkeyPatch, generator: str, project: str, network: str) -> None:
    def delete() -> None:
        held = Project.get(project).get_network_without_series_values(network)
        held.remove_component("Generator", generator)
        held.save(title="theirs")

    _land_before_the_next_write(monkeypatch, delete)


@when(
    parsers.parse(
        'generator "{generator}" of "{project}"/"{network}" is deleted after the next form '
        "checks its base, before it reads its upload"
    )
)
def _(monkeypatch: pytest.MonkeyPatch, generator: str, project: str, network: str) -> None:
    original = Project._build_staging
    pending = [True]

    def build_staging(self: Project, *args: Any, **kwargs: Any) -> Any:
        if pending:
            pending.clear()
            held = Project.get(project).get_network_without_series_values(network)
            held.remove_component("Generator", generator)
            held.save(title="theirs")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Project, "_build_staging", build_staging)


@when(
    parsers.parse(
        'the next batch reads version "{label}" of "{project}"/"{network}" as the current one'
    )
)
def _(
    monkeypatch: pytest.MonkeyPatch,
    versions_context: VersionsContext,
    label: str,
    project: str,
    network: str,
) -> None:
    """Another save overtakes the batch's read before it writes."""
    original = Project.get_network_without_series_values
    read = VersionId(versions_context.by_label[label])
    pending = [True]

    def get_network_without_series_values(
        self: Project, name: str, *, version_id: VersionId | None = None
    ) -> Any:
        if pending and version_id is None and (self.name, name) == (project, network):
            pending.clear()
            return original(self, name, version_id=read)
        return original(self, name, version_id=version_id)

    monkeypatch.setattr(
        Project, "get_network_without_series_values", get_network_without_series_values
    )


@then(parsers.parse('the problem detail names version "{label}" as the If-Match'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    detail: str = _body(lifecycle_context)["detail"]
    assert f"the If-Match names version {versions_context.by_label[label]!r}" in detail, detail


@then(
    parsers.parse(
        'the problem detail names the current version of network "{network}" of "{project}" '
        "as the one it is at"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    detail: str = _body(lifecycle_context)["detail"]
    current = Project.get(project).get_network_record(network).version.version_id
    assert detail.endswith(f"the network is now at {current!r}"), detail
