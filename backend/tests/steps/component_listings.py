from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor import Project


@when(parsers.parse('the buses {names} are posted to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, names: str, project: str, network: str) -> None:
    for name in names.split(","):
        response = post(
            _client(lifecycle_context),
            components_url("buses", project, network),
            {"component_type": "Bus", "name": name.strip()},
        )
        assert response.status_code == 201, response.text


@when(parsers.parse('{count:d} buses are saved to "{project}"/"{network}"'))
def _(count: int, project: str, network: str) -> None:
    held = Project.get(project).get_network(network)
    for index in range(count):
        held.add_component("Bus", f"bus_{index:04d}")
    held.save(title=f"add {count} buses")


@then(parsers.parse("the component listing holds {count:d} components"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    assert len(_body(lifecycle_context)["items"]) == count


@then(parsers.parse("the component listing reads {names}"))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    listed = [item["name"] for item in _body(lifecycle_context)["items"]]
    assert listed == [name.strip() for name in names.split(",")], listed


@then(
    parsers.parse(
        "the component listing reports a total of {total:d}, a limit of {limit:d} "
        "and an offset of {offset:d}"
    )
)
def _(lifecycle_context: LifecycleContext, total: int, limit: int, offset: int) -> None:
    body = _body(lifecycle_context)
    assert (body["total"], body["limit"], body["offset"]) == (total, limit, offset), body


@then(
    parsers.parse(
        "the component listing reports a total of {total:d}, no limit and an offset of {offset:d}"
    )
)
def _(lifecycle_context: LifecycleContext, total: int, offset: int) -> None:
    body = _body(lifecycle_context)
    assert (body["total"], body["limit"], body["offset"]) == (total, None, offset), body
