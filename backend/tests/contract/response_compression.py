from typing import Any

import httpx

from tests.acceptance.support.alias import Aliases

# A body under 500 bytes is sent as it is, so each network here is large enough to compress.
_BUS_COUNT = 20
_TIMESTEPS = [f"t{index}" for index in range(24)]
_ACCEPTS_GZIP = {"Accept-Encoding": "gzip"}


def _create_network(client: httpx.Client, aliases: Aliases, timesteps: list[str]) -> str:
    project = aliases.alias("compression")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    body = {"name": "baseline", "framework": "PyPSA", "timesteps": timesteps}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    return f"/projects/{project}/networks/baseline"


def _add(client: httpx.Client, path: str, operations: list[dict[str, Any]]) -> None:
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text


def _confirm_gzip_json(response: httpx.Response) -> None:
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"].startswith("application/json"), response.headers
    assert response.headers.get("Content-Encoding") == "gzip", response.headers
    assert "Accept-Encoding" in response.headers.get("Vary", ""), response.headers


def test_a_component_listing_is_sent_gzip_encoded_to_a_client_that_accepts_gzip(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_network(client, aliases, [])
    _add(
        client,
        path,
        [
            {"op": "create", "type": "buses", "name": f"bus_{index:04d}"}
            for index in range(_BUS_COUNT)
        ],
    )

    # Act
    response = client.get(f"{path}/components/buses", headers=_ACCEPTS_GZIP)

    # Assert
    _confirm_gzip_json(response)
    assert len(response.json()["items"]) == _BUS_COUNT


def test_an_input_series_read_is_streamed_gzip_encoded(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_network(client, aliases, _TIMESTEPS)
    _add(
        client,
        path,
        [
            {"op": "create", "type": "buses", "name": "zone_1"},
            {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1"}},
            {"op": "create", "type": "loads", "name": "spare", "body": {"bus": "zone_1"}},
            {
                "op": "create",
                "type": "generators",
                "name": "gas",
                "body": {"bus": "zone_1", "p_nom": 100.0},
            },
        ],
    )
    count = len(_TIMESTEPS)
    demand: list[Any] = [index + 0.5 for index in range(count)]
    demand[1:3] = ["Infinity", "NaN"]
    written = {
        "loads": {"p_set": {"demand": demand, "spare": [2.0 * index for index in range(count)]}},
        "generators": {"p_max_pu": {"gas": [0.25] * count}, "p_min_pu": {"gas": [0.1] * count}},
    }
    response = client.patch(f"{path}/series", json=written)
    assert response.status_code == httpx.codes.OK, response.text

    # Act
    response = client.get(f"{path}/series", headers=_ACCEPTS_GZIP)

    # Assert
    _confirm_gzip_json(response)
    assert response.json()["series"] == written
