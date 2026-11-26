"""Networks written and solved through a running server's HTTP API, for the contract
tests. Every run a test submits must end before the test does: the worker server's solver
harness binds its next instruction to the next run it meets."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import httpx

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate
from tests.acceptance.support.alias import Aliases
from tests.support.waits import wait_until

PROBLEM_JSON = "application/problem+json"

_URL_TOKENS = {
    "Bus": "buses",
    "Carrier": "carriers",
    "Generator": "generators",
    "GlobalConstraint": "global_constraints",
    "Link": "links",
    "Load": "loads",
    "Store": "stores",
    "Global": "globals",
    "Node": "nodes",
    "Tech": "techs",
    "TechNode": "tech_nodes",
}
_ENDED = {"succeeded", "failed", "cancelled"}


def create_project(client: httpx.Client, aliases: Aliases, name: str) -> str:
    project = aliases.alias(name)
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    return project


def create_network(
    client: httpx.Client,
    project: str,
    name: str,
    timesteps: Sequence[str],
    components: Sequence[Mapping[str, Any]],
    *,
    framework: str = "PyPSA",
) -> str:
    """``components`` are component bodies, each naming its ``component_type``. Answers the
    network's path."""
    body = {"name": name, "framework": framework, "timesteps": list(timesteps)}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    path = f"/projects/{project}/networks/{name}"
    operations = [
        {
            "op": "create",
            "type": _URL_TOKENS[component["component_type"]],
            "name": component["name"],
            "body": {
                key: value
                for key, value in component.items()
                if key not in {"component_type", "name"}
            },
        }
        for component in components
    ]
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return path


def build_template_components(template: str) -> list[dict[str, Any]]:
    held = TEMPLATES[template]
    assert isinstance(held, BuiltTemplate), template
    return [
        {"component_type": component.component_type, "name": component.name, **component.attributes}
        for component in held.components
    ]


def write_series(client: httpx.Client, path: str, item: str, values: Sequence[float | str]) -> str:
    """``item`` is ``<url token>/<attribute>/<component>``. Answers the version written."""
    response = client.put(f"{path}/series/{item}", json={"values": list(values)})
    assert response.status_code == httpx.codes.OK, response.text
    return read_current_version(client, path)


def read_current_version(client: httpx.Client, path: str) -> str:
    response = client.get(path)
    assert response.status_code == httpx.codes.OK, response.text
    version_id: str = response.json()["version_id"]
    return version_id


def solve(client: httpx.Client, path: str, params: Mapping[str, Any] | None = None) -> str:
    """Answers the ID of the run, which succeeded. None for ``params`` chooses HiGHS, as a
    PyPSA solve needs."""
    solve_params = {"solver": "highs"} if params is None else dict(params)
    response = client.post(f"{path}/runs", json={"solve_params": solve_params})
    assert response.status_code == httpx.codes.ACCEPTED, response.text
    run_id: str = response.json()["id"]
    ended = wait_until_ended(client, run_id)
    assert ended["status"] == "succeeded", ended
    return run_id


def wait_until_ended(client: httpx.Client, run_id: str) -> dict[str, Any]:
    ended: dict[str, Any] = {}

    def has_ended() -> bool:
        response = client.get(f"/runs/{run_id}")
        assert response.status_code == httpx.codes.OK, response.text
        ended.update(response.json())
        return ended["status"] in _ENDED

    wait_until(has_ended, f"the run {run_id!r}")
    return ended


def assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem
