from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@when(parsers.parse('the buses {names} are posted to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, names: str, project: str, network: str) -> None:
    for name in names.split(","):
        response = post(
            _client(lifecycle_context),
            components_url("buses", project, network),
            {"component_type": "Bus", "name": name.strip()},
        )
        assert response.status_code == 201, response.text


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
