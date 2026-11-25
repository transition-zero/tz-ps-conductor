"""The "single-snapshot dispatch" network over two timesteps, with a p_set of 30 then 20
for its load, solved by the real solver: generator "gas" produces 30 then 20."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    assert_problem,
    build_template_components,
    create_network,
    create_project,
    read_current_version,
    solve,
    write_series,
)

_TIMESTEPS = ["t0", "t1"]
_NEVER_HELD = "0123456789abcdef"
_IMMUTABLE = "private, max-age=31536000, immutable"
_ITEM = "generators/p/gas"
_READS = ["series", "index", "item", "csv"]
_JSON_READS = ["series", "index", "item"]


def _create_dispatch(client: httpx.Client, aliases: Aliases, project: str = "dispatch") -> str:
    path = create_network(
        client,
        create_project(client, aliases, project),
        "baseline",
        _TIMESTEPS,
        build_template_components("single-snapshot dispatch"),
    )
    write_series(client, path, "loads/p_set/demand", [30.0, 20.0])
    return path


def _read_output(
    client: httpx.Client,
    path: str,
    read: str,
    *,
    version: str | None = None,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
) -> httpx.Response:
    """``read`` is ``series``, ``index``, ``item`` (generator "gas"'s p) or ``csv`` (the same
    series as a sheet, which names its version in the body: the current one by default)."""
    if read == "csv":
        body = {
            "type": "generators",
            "attribute": "p",
            "components": ["gas"],
            "version": version or read_current_version(client, path),
        }
        return client.post(f"{path}/results/series:csv", json=body)
    query = dict(params or {}) | ({} if version is None else {"version": version})
    url = {
        "series": f"{path}/results/series",
        "index": f"{path}/results/series:index",
        "item": f"{path}/results/series/{_ITEM}",
    }[read]
    return client.get(url, params=query, headers=headers or {})


def _read_body(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == httpx.codes.OK, response.text
    body: dict[str, Any] = response.json()
    return body


def _build_series_by_identity(series: dict[str, Any]) -> dict[str, Any]:
    return {
        f"{token}.{attribute}.{component}": held
        for token, attributes in series.items()
        for attribute, components in attributes.items()
        for component, held in components.items()
    }


def _build_result_series(results: dict[str, Any]) -> dict[str, list[Any]]:
    return {
        identity: values
        for identity, values in _build_series_by_identity(results["outputs"]).items()
        if isinstance(values, list)
    }


def test_paged_output_reads_give_the_series_the_results_give(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    current = read_current_version(client, path)
    results = _read_body(client.get(f"{path}/results"))

    # Act
    pages = [
        client.get(f"{path}/results/series", params={"offset": offset, "limit": 1})
        for offset in range(len(_TIMESTEPS))
    ]

    # Assert
    joined: dict[str, list[Any]] = {}
    for page in pages:
        assert (_read_body(page)["version_id"], page.headers["ETag"]) == (current, f'"{current}"')
        for identity, values in _build_series_by_identity(page.json()["series"]).items():
            joined.setdefault(identity, []).extend(values)
    expected = _build_result_series(results)
    assert expected, "the results hold no series, so this test proves nothing"
    assert joined == expected


def test_the_output_index_lists_each_series_the_results_hold_with_its_length(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    results = _read_body(client.get(f"{path}/results"))

    # Act
    index = _read_body(client.get(f"{path}/results/series:index"))

    # Assert
    expected = _build_result_series(results)
    assert expected, "the results hold no series, so this test proves nothing"
    assert _build_series_by_identity(index["series"]) == dict.fromkeys(expected, len(_TIMESTEPS))


def test_the_input_series_of_a_solved_network_hold_none_of_its_outputs(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)

    # Act
    read = _read_body(client.get(f"{path}/series"))

    # Assert
    assert set(_build_series_by_identity(read["series"])) == {"loads.p_set.demand"}


@pytest.mark.parametrize("read", _READS)
def test_an_output_read_of_a_network_no_solve_wrote_is_409_network_not_solved(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)

    # Act
    response = _read_output(client, path, read)

    # Assert
    assert_problem(response, httpx.codes.CONFLICT, "network-not-solved")


@pytest.mark.parametrize("read", _JSON_READS)
def test_after_an_edit_an_output_read_is_409_and_one_at_the_solved_version_names_it(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    solved = read_current_version(client, path)
    write_series(client, path, "loads/p_set/demand", [35.0, 25.0])

    # Act
    current = _read_output(client, path, read)
    named = _read_output(client, path, read, version=solved)

    # Assert
    assert_problem(current, httpx.codes.CONFLICT, "network-not-solved")
    assert (_read_body(named)["version_id"], named.headers["ETag"]) == (solved, f'"{solved}"')


@pytest.mark.parametrize("read", _JSON_READS)
def test_an_output_read_that_names_latest_sets_no_cache_policy(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    """PostgreSQL reads @latest as the current version and git refuses it, so this holds
    whatever the status. On PostgreSQL no read is cacheable for good, so no change to the
    cache rule for @latest alone can fail this test."""
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)

    # Act
    response = _read_output(client, path, read, version="@latest")

    # Assert
    assert "Cache-Control" not in response.headers


@pytest.mark.parametrize("read", _JSON_READS)
def test_an_output_read_of_a_version_id_a_recreated_network_gives_again_was_never_cacheable(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    """PostgreSQL numbers a network's versions from 1 again once it is deleted and created
    again, so there the URL of an earlier read answers the new network; git does not."""
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    solved = read_current_version(client, path)
    earlier = _read_output(client, path, read, version=solved)
    assert earlier.status_code == httpx.codes.OK, earlier.text
    deleted = client.delete(path)
    assert deleted.status_code == httpx.codes.NO_CONTENT, deleted.text
    project = path.split("/")[2]
    create_network(
        client,
        project,
        "baseline",
        _TIMESTEPS,
        build_template_components("single-snapshot dispatch"),
    )
    write_series(client, path, "loads/p_set/demand", [30.0, 20.0])
    solve(client, path)

    # Act
    again = _read_output(
        client, path, read, version=solved, headers={"If-None-Match": earlier.headers["ETag"]}
    )

    # Assert
    if read_current_version(client, path) != solved:
        assert earlier.headers.get("Cache-Control") == _IMMUTABLE
        return
    assert "Cache-Control" not in earlier.headers
    assert again.status_code == httpx.codes.OK, again.text


def test_the_output_csv_names_the_version_it_was_written_at(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    solved = read_current_version(client, path)
    write_series(client, path, "loads/p_set/demand", [35.0, 25.0])

    # Act
    response = _read_output(client, path, "csv", version=solved)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["ETag"] == f'"{solved}"'
    assert response.headers["content-type"].split(";")[0] == "text/csv"
    assert response.headers["content-disposition"] == 'attachment; filename="generators-p.csv"'
    assert response.text.split("\r\n") == ["timestep,gas [MW]", "t0,30", "t1,20"]


@pytest.mark.parametrize("read", _READS)
def test_an_output_read_at_a_version_the_network_never_held_is_404_version_not_found(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)

    # Act
    response = _read_output(client, path, read, version=_NEVER_HELD)

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "version-not-found")


@pytest.mark.parametrize("read", _READS)
def test_an_output_read_of_a_network_that_does_not_exist_is_404_network_not_found(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    # Arrange
    project = create_project(client, aliases, "empty")
    path = f"/projects/{project}/networks/ghost"

    # Act
    response = _read_output(client, path, read, version=None if read != "csv" else _NEVER_HELD)

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


@pytest.mark.parametrize("read", ["series", "index"])
def test_an_output_read_naming_a_url_token_the_framework_does_not_declare_is_422(
    client: httpx.Client, aliases: Aliases, read: str
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)

    # Act
    response = _read_output(client, path, read, params={"type": "widgets"})

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "unknown-component-type")
