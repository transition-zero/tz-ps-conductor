"""The "single-snapshot expansion" network is one bus with a 30 MW load and a gas
generator whose capacity costs 10 per MW, so its results hold a p_nom_opt constant and a p
series of one value. The "single-snapshot dispatch" network over two timesteps, with a
p_set of 30 then 20 for its load, holds a p series of two values."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    build_template_components,
    create_network,
    create_project,
    solve,
    write_series,
)


def _create(client: httpx.Client, aliases: Aliases, template: str, timesteps: list[str]) -> str:
    return create_network(
        client,
        create_project(client, aliases, template.replace(" ", "-")),
        "baseline",
        timesteps,
        build_template_components(template),
    )


def _create_expansion(client: httpx.Client, aliases: Aliases) -> str:
    return _create(client, aliases, "single-snapshot expansion", ["t0"])


def _list_generators(
    client: httpx.Client, path: str, *, outputs: bool, headers: dict[str, str] | None = None
) -> httpx.Response:
    params = {"outputs": "true"} if outputs else {}
    return client.get(f"{path}/components/generators", params=params, headers=headers or {})


def _read_listing(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == httpx.codes.OK, response.text
    listing: dict[str, Any] = response.json()
    return listing


def test_a_solved_version_answers_each_components_output_constants_beside_its_rows(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)
    solve(client, path)

    # Act
    listing = _read_listing(_list_generators(client, path, outputs=True))

    # Assert
    outputs = listing["outputs"]
    assert len(listing["items"]) == 1
    assert outputs["status"] == "succeeded"
    gas = {attribute: outputs["values"]["gas"][attribute] for attribute in ("p_nom_opt", "p")}
    assert gas == {"p_nom_opt": pytest.approx(30.0), "p": pytest.approx(30.0)}
    assert outputs["series"] == {}
    assert all("p_nom_opt" not in item for item in listing["items"]), listing["items"]


def test_a_solved_version_answers_the_length_of_each_longer_output_series(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases, "single-snapshot dispatch", ["t0", "t1"])
    write_series(client, path, "loads/p_set/demand", [30.0, 20.0])
    solve(client, path)

    # Act
    listing = _read_listing(_list_generators(client, path, outputs=True))

    # Assert
    outputs = listing["outputs"]
    assert outputs["series"]["gas"]["p"] == 2
    assert "p" not in outputs["values"].get("gas", {})


def test_a_version_with_no_solve_answers_its_status_and_no_outputs(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)

    # Act
    listing = _read_listing(_list_generators(client, path, outputs=True))

    # Assert
    outputs = listing["outputs"]
    assert len(listing["items"]) == 1
    assert (outputs["status"], outputs["values"], outputs["series"]) == ("not_run", {}, {})


def test_an_edit_after_a_solve_leaves_the_current_version_with_no_outputs(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)
    solve(client, path)
    added = client.post(
        f"{path}/components/buses", json={"component_type": "Bus", "name": "zone_2"}
    )
    assert added.status_code == httpx.codes.CREATED, added.text

    # Act
    listing = _read_listing(_list_generators(client, path, outputs=True))

    # Assert
    outputs = listing["outputs"]
    assert (outputs["status"], outputs["values"], outputs["series"]) == ("not_run", {}, {})


def test_a_listing_without_outputs_holds_no_outputs_and_each_form_has_its_own_marked_etag(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)
    solve(client, path)

    # Act
    without = _list_generators(client, path, outputs=False)
    with_outputs = _list_generators(client, path, outputs=True)

    # Assert
    version_id = _read_listing(without)["version_id"]
    assert "outputs" not in without.json()
    assert _read_listing(with_outputs)["version_id"] == version_id
    etags = {without.headers["ETag"], with_outputs.headers["ETag"]}
    assert len(etags) == 2, etags
    assert f'"{version_id}"' not in etags


def test_a_listing_with_outputs_is_not_modified_by_the_etag_of_one_without_them(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)
    without = _list_generators(client, path, outputs=False)
    assert without.status_code == httpx.codes.OK, without.text

    # Act
    response = _list_generators(
        client, path, outputs=True, headers={"If-None-Match": without.headers["ETag"]}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
