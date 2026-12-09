from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401  # registers the framework the imported file names
from fastapi.testclient import TestClient

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    create_project,
    network_url,
    use_storage,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_QUERY_PATH = f"{network_url()}/results/measures:query"


@pytest.fixture
def api_client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    use_storage(monkeypatch, default_storage)
    with ExitStack() as stack:
        yield build_client(stack)


def _build_pypsa_network() -> pypsa.Network:
    network = pypsa.Network(name=NETWORK)
    network.set_snapshots(list(pd.date_range("2030-01-01", periods=3, freq="h")))
    network.add("Bus", "zone")
    network.add("Load", "demand", bus="zone", p_set=[10.0, 20.0, 15.0])
    network.add(
        "Generator",
        "gas",
        bus="zone",
        p_nom=30.0,
        p_nom_extendable=True,
        capital_cost=1.0,
        marginal_cost=2.0,
    )
    return network


@pytest.fixture(scope="module")
def solved_file(tmp_path_factory: pytest.TempPathFactory) -> Path:
    network = _build_pypsa_network()
    network.optimize(solver_name="highs")
    path = tmp_path_factory.mktemp("solved") / "solved.nc"
    network.export_to_netcdf(str(path))
    return path


@pytest.fixture(scope="module")
def unsolved_file(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("unsolved") / "unsolved.nc"
    _build_pypsa_network().export_to_netcdf(str(path))
    return path


def _import(api_client: TestClient, path: Path) -> str:
    """The id of the version the file is saved as, as a file import saves it."""
    create_project(api_client)
    network = Network.load_network_file("pypsa", path, name=NETWORK)
    holder = Project.get(PROJECT)
    return holder.add_imported_network(network, title="Imported", import_id="import-1").version_id


def test_an_imported_solved_version_answers_its_measures(
    api_client: TestClient, solved_file: Path
) -> None:
    """An imported version holds results and names no run, so the measures of the charts
    are read by version or not at all."""
    version = _import(api_client, solved_file)

    answer = api_client.post(_QUERY_PATH, json={})

    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["version_id"] == version
    assert [measure["name"] for measure in body["measures"]]


def test_the_version_named_in_the_query_is_read(api_client: TestClient, solved_file: Path) -> None:
    """A version the network does not hold answers 404, so the parameter is not ignored."""
    _import(api_client, solved_file)

    answer = api_client.post(f"{_QUERY_PATH}?version=nonesuch", json={})

    assert answer.status_code == 404, answer.text


def test_a_version_that_holds_no_results_is_refused(
    api_client: TestClient, unsolved_file: Path
) -> None:
    version = _import(api_client, unsolved_file)

    answer = api_client.post(f"{_QUERY_PATH}?version={version}", json={})

    assert answer.status_code == 409, answer.text
    assert answer.json()["type"].endswith("/network-not-solved")


def test_a_measure_the_framework_does_not_declare_is_refused(
    api_client: TestClient, solved_file: Path
) -> None:
    _import(api_client, solved_file)

    answer = api_client.post(_QUERY_PATH, json={"measures": ["nonesuch"]})

    assert answer.status_code == 422, answer.text


_CALCULATE_PATH = f"{network_url()}/results/derived-values:calculate"
_SENT_VALUES = {"derived_values": [{"name": "peak_load", "expression": "max(sum(Load.p_set))"}]}


def test_a_sent_formula_is_worked_out_from_an_imported_version(
    api_client: TestClient, solved_file: Path
) -> None:
    """A custom statistic is worked out before it is saved, which a run answered. An
    imported version has no run, so it answers here."""
    version = _import(api_client, solved_file)

    answer = api_client.post(_CALCULATE_PATH, json=_SENT_VALUES)

    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["version_id"] == version
    assert [value["name"] for value in body["derived_values"]] == ["peak_load"]


def test_a_sent_formula_is_refused_for_a_version_that_holds_no_results(
    api_client: TestClient, unsolved_file: Path
) -> None:
    version = _import(api_client, unsolved_file)

    answer = api_client.post(f"{_CALCULATE_PATH}?version={version}", json=_SENT_VALUES)

    assert answer.status_code == 409, answer.text
    assert answer.json()["type"].endswith("/network-not-solved")
