from __future__ import annotations

from pytest_bdd import given, parsers, then

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_EXPANSION
from tests.steps.api_client import (
    add_components,
    build_component_bodies,
    components_url,
    create_network,
    create_project,
    get,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@given(parsers.parse('project "{project}" holds network "{network}" with the expansion components'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network)
    add_components(client, build_component_bodies(SINGLE_SNAPSHOT_EXPANSION), project, network)


@then(
    parsers.parse(
        'generator "{name}" of "{project}"/"{network}" holds a p_nom of {p_nom:f} and is not '
        "extendable"
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, project: str, network: str, p_nom: float
) -> None:
    listing = get(_client(lifecycle_context), components_url("generators", project, network))
    (body,) = [item for item in listing.json()["items"] if item["name"] == name]
    assert body["p_nom"] == p_nom, body
    assert body["p_nom_extendable"] is False, body


@then("the network names no run as the source of its results")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["results_run_id"] is None
