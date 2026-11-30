"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, cast

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import NetworkWarehouse, Warehouse
from tz_ps_http.routes import get_warehouse_dependency

from tests.steps.api_client import network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)


class _CountingNetworks:
    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks
        self.writes = 0

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def update(self, *args: Any, **kwargs: Any) -> Any:
        self.writes += 1
        return self._networks.update(*args, **kwargs)

    def write_series(self, *args: Any, **kwargs: Any) -> Any:
        self.writes += 1
        return self._networks.write_series(*args, **kwargs)


@dataclass
class BatchContext:
    networks: _CountingNetworks | None = None


@pytest.fixture
def batch_context() -> BatchContext:
    return BatchContext()


def _send_batch(
    context: LifecycleContext, body: str, project: str, network: str, if_match: str | None = None
) -> None:
    headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
    response: Response = _client(context).post(
        f"{network_url(project, network)}/components:batch",
        content=body.encode("utf-8"),
        headers={"Content-Type": "application/json", **headers},
    )
    context.response = response


@given("the network writes the warehouse takes are counted")
def _(lifecycle_context: LifecycleContext, batch_context: BatchContext) -> None:
    warehouse = get_warehouse()
    counting = _CountingNetworks(warehouse.networks)
    batch_context.networks = counting
    counted = Warehouse(
        networks=cast(NetworkWarehouse, counting),
        projects=warehouse.projects,
        workflows=warehouse.workflows,
    )
    app: Any = _client(lifecycle_context).app
    app.dependency_overrides[get_warehouse_dependency] = lambda: counted


@given(
    parsers.parse(
        'generator "{generator}" of "{project}"/"{network}" names the missing bus "{bus}"'
    )
)
def _(generator: str, project: str, network: str, bus: str) -> None:
    """Written below HTTP, as an import would write it: every save over HTTP refuses it."""
    holder = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).get(project)
    held = holder.get_network(network)
    held.add_component("Generator", generator, bus=bus)
    holder.save_network(held, title="import")


@given(
    parsers.parse(
        'generator "{generator}" of "{project}"/"{network}" holds a marginal_cost curve '
        "that does not reach 1"
    )
)
def _(generator: str, project: str, network: str) -> None:
    """Written below HTTP, as an import would write it: every save over HTTP refuses it."""
    holder = Project.build_factory(
        get_warehouse(), get_series_staging_space(), get_evaluation_lock()
    ).get(project)
    held = holder.get_network(network)
    held.add_component("Bus", "b").add_component("Generator", generator, bus="b", p_nom=100)
    held.get_component_handle("Generator", generator).set_curve(marginal_cost={0.0: 0.0, 0.5: 50.0})
    holder.save_network(held, title="import")


@when(
    parsers.re(r'(?P<body>\{.*\}) is sent as a batch to "(?P<project>[^"]+)"/"(?P<network>[^"]+)"$')
)
def _(lifecycle_context: LifecycleContext, body: str, project: str, network: str) -> None:
    _send_batch(lifecycle_context, body, project, network)


@when(
    parsers.re(
        r'(?P<body>\{.*\}) is sent as a batch to "(?P<project>[^"]+)"/"(?P<network>[^"]+)", '
        r'if it is still at version "(?P<label>[^"]+)"$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    body: str,
    project: str,
    network: str,
    label: str,
) -> None:
    _send_batch(lifecycle_context, body, project, network, versions_context.by_label[label])


def _build_one_update(path: str, patch: str) -> str:
    url_token, name = path.split("/", 1)
    operation = {"op": "update", "type": url_token, "name": name, "body": json.loads(patch)}
    return json.dumps({"operations": [operation]})


@when(
    parsers.re(
        r'"(?P<path>[^"]+)" of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" is updated in a batch '
        r"with (?P<patch>\{.*\})$"
    )
)
def _(
    lifecycle_context: LifecycleContext, path: str, project: str, network: str, patch: str
) -> None:
    _send_batch(lifecycle_context, _build_one_update(path, patch), project, network)


@when(
    parsers.re(
        r'"(?P<path>[^"]+)" of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" is updated in a batch, '
        r'if it is still at version "(?P<label>[^"]+)", with (?P<patch>\{.*\})$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    project: str,
    network: str,
    label: str,
    patch: str,
) -> None:
    body = _build_one_update(path, patch)
    _send_batch(lifecycle_context, body, project, network, versions_context.by_label[label])


@then(parsers.re(r"the batch answers (?P<components>.+)$"))
def _(lifecycle_context: LifecycleContext, components: str) -> None:
    body: Any = _body(lifecycle_context)
    answered = [
        "nothing" if component is None else f'"{component["component_type"]} {component["name"]}"'
        for component in body["components"]
    ]
    assert answered == re.findall(r'"[^"]+"|nothing', components), body


@then(parsers.parse("the warehouse took {count:d} network write"))
def _(batch_context: BatchContext, count: int) -> None:
    assert batch_context.networks is not None, "the writes are not being counted"
    assert batch_context.networks.writes == count


@then(parsers.parse('the problem detail starts with "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    detail: str = _body(lifecycle_context)["detail"]
    assert detail.startswith(text), detail


@then(parsers.parse('the problem detail reads "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    assert _body(lifecycle_context)["detail"] == text, _body(lifecycle_context)["detail"]
