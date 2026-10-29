from __future__ import annotations

import json
import unicodedata
from dataclasses import dataclass, field

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentSelection,
    NetworkRecord,
    ReferenceIndex,
    VersionId,
    build_reference_index,
)

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _client
from tz_ps_composer import Network, Project

_TIMESTEP_COUNT = 600
_POST = "POST "


@dataclass
class ComponentReadsContext:
    answers: list[bytes] = field(default_factory=list)


@pytest.fixture
def component_reads_context() -> ComponentReadsContext:
    return ComponentReadsContext()


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" with a long series on its generators '
        "and load"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(
        client, project, network, timesteps=[f"t{index}" for index in range(_TIMESTEP_COUNT)]
    )
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        {"component_type": "Bus", "name": "zone_2", "v_nom": 110.0},
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "zone_1",
            "p_nom": 100.0,
            "marginal_cost": 50.0,
        },
        {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom_extendable": True},
        {"component_type": "Load", "name": "demand", "bus": "zone_2"},
        {
            "component_type": "Link",
            "name": "ccgt",
            "bus0": "zone_1",
            "bus1": "zone_2",
            "p_nom": 200.0,
            "efficiency": {"0.0": 0.0, "0.5": 0.5, "1.0": 0.6},
        },
    )
    for response in add_components(client, bodies, project, network):
        assert response.status_code == 201, response.text
    series = {
        "generators": {
            "p_max_pu": {"gas": [0.5] * _TIMESTEP_COUNT, "wind": [0.25] * _TIMESTEP_COUNT}
        },
        "loads": {"p_set": {"demand": [80.0] * _TIMESTEP_COUNT}},
    }
    response = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(series).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert response.status_code == 200, response.text


@when(parsers.parse('the component read "{read}" of "{project}"/"{network}" is sent'))
@when(parsers.parse('the component read "{read}" of "{project}"/"{network}" is sent again'))
def _(
    lifecycle_context: LifecycleContext,
    component_reads_context: ComponentReadsContext,
    read: str,
    project: str,
    network: str,
) -> None:
    response = _send_component_read(_client(lifecycle_context), network_url(project, network), read)
    lifecycle_context.response = response
    component_reads_context.answers.append(response.content)


def _send_component_read(client: TestClient, url: str, read: str) -> Response:
    """A read that starts with ``POST`` sends the JSON after its path as the body."""
    if not read.startswith(_POST):
        return get(client, f"{url}/{read}")
    path, body = read.removeprefix(_POST).split(" ", 1)
    return post(client, f"{url}/{path}", json.loads(body))


@dataclass(frozen=True)
class _FullLoad:
    """Answers each call a component read makes of a no-series network from a whole ``Network``,
    so a read answered this way is the read as it stood before the no-series read. A selection
    is filtered and cut here, as the route did before the warehouse paged."""

    record: NetworkRecord
    network: Network
    selection: ComponentSelection | None

    @property
    def name(self) -> str:
        return self.network.name

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        if self.selection is None:
            return self.network.components
        end = None if self.selection.limit is None else self.selection.offset + self.selection.limit
        return tuple(self._list_matches()[self.selection.offset : end])

    @property
    def component_total(self) -> int | None:
        return None if self.selection is None else len(self._list_matches())

    def _list_matches(self) -> list[ComponentModel]:
        assert self.selection is not None
        prefix = _fold(self.selection.name_prefix)
        return [
            component
            for component in self.network.list_components(self.selection.component_type)
            if _fold(component.name).startswith(prefix)
        ]

    def list_components(self, component_type: str) -> list[ComponentModel]:
        return self.network.list_components(component_type)

    def build_reference_index(self) -> ReferenceIndex:
        return build_reference_index(
            self.network.components, self.network.framework.component_types
        )


def _fold(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold()


@when("the component reads are answered from a full load from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def from_a_full_load(
        project: Project,
        name: str,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | None = None,
    ) -> _FullLoad:
        return _FullLoad(
            project.get_network_record(name, version_id=version_id),
            project.get_network(name, version_id=version_id),
            components,
        )

    monkeypatch.setattr(Project, "get_network_no_series", from_a_full_load)


@then("both answers hold the same bytes")
def _(lifecycle_context: LifecycleContext, component_reads_context: ComponentReadsContext) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 200, lifecycle_context.response.text
    first, second = component_reads_context.answers
    assert first == second
