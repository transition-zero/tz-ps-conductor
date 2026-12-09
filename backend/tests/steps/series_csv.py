from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_testing.paths import REPOSITORY

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    network_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _client

_FIXTURE = REPOSITORY / "contracts" / "fixtures" / "wide-series.json"

_CSV_MEDIA_TYPE = "text/csv"


@dataclass
class SeriesCsvContext:
    fixture: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def series_csv_context() -> SeriesCsvContext:
    return SeriesCsvContext(json.loads(_FIXTURE.read_text(encoding="utf-8")))


@given(parsers.parse('project "{project}" holds the CSV network'))
def _(
    lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext, project: str
) -> None:
    client = _client(lifecycle_context)
    fixture = series_csv_context.fixture
    create_project(client, project)
    create_network(client, project, "baseline", timesteps=fixture["timesteps"])
    bus = {"component_type": "Bus", "name": "zone_1"}
    generators = tuple(
        {"component_type": "Generator", "name": name, "bus": "zone_1"}
        for name in fixture["components"]
    )
    add_components(client, (bus, *generators), project, "baseline")
    patch = {fixture["type"]: {fixture["attribute"]: fixture["series"]}}
    written = patch_bytes(
        client,
        f"{network_url(project, 'baseline')}/series",
        json.dumps(patch).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert written.status_code == 200, written.text


def _download(
    context: LifecycleContext,
    fixture: dict[str, Any],
    *,
    components: list[str] | None = None,
    component_type: str | None = None,
    network: str = "baseline",
    version: str | None = None,
) -> None:
    client = _client(context)
    if version is None:
        version = client.get(network_url("acme", "baseline")).json()["version_id"]
    body = {
        "type": component_type or fixture["type"],
        "attribute": fixture["attribute"],
        "components": fixture["components"] if components is None else components,
        "version": version,
    }
    context.response = post(client, f"{network_url('acme', network)}/series:csv", body)


@when("the CSV of the fixture's components is downloaded at the current version")
def _(lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext) -> None:
    _download(lifecycle_context, series_csv_context.fixture)


@when("the CSV of the fixture's components is downloaded at the remembered version")
def _(lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    _download(lifecycle_context, series_csv_context.fixture, version=lifecycle_context.version_id)


@when(parsers.parse('the CSV of "{names}" is downloaded at the current version'))
def _(
    lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext, names: str
) -> None:
    components = [name.strip() for name in names.split(", ")]
    _download(lifecycle_context, series_csv_context.fixture, components=components)


@when(parsers.parse('the CSV of type "{url_token}" is downloaded at the current version'))
def _(
    lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext, url_token: str
) -> None:
    _download(lifecycle_context, series_csv_context.fixture, component_type=url_token)


@when(parsers.parse('the CSV of network "{network}" is downloaded at the current version'))
def _(
    lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext, network: str
) -> None:
    _download(lifecycle_context, series_csv_context.fixture, network=network)


def _read_text(context: LifecycleContext) -> str:
    assert context.response is not None, "no request has been sent"
    return context.response.content.decode("utf-8")


@then(parsers.parse('the answer is a CSV attachment named "{file_name}"'))
def _(lifecycle_context: LifecycleContext, file_name: str) -> None:
    response = lifecycle_context.response
    assert response is not None, "no request has been sent"
    assert response.headers["content-type"].split(";")[0] == _CSV_MEDIA_TYPE
    assert response.headers["content-disposition"] == f'attachment; filename="{file_name}"'


@then("the file is the fixture's CSV, byte for byte")
def _(lifecycle_context: LifecycleContext, series_csv_context: SeriesCsvContext) -> None:
    assert _read_text(lifecycle_context) == series_csv_context.fixture["csv"]


@when("every read of the staged series fails")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    import tz_ps_duckdb_filesystem

    monkeypatch.setattr(
        tz_ps_duckdb_filesystem, "SERIES_URL", tz_ps_duckdb_filesystem.build_url("missing")
    )


@then(parsers.parse('the file\'s header is "{header}"'))
def _(lifecycle_context: LifecycleContext, header: str) -> None:
    assert _read_text(lifecycle_context).split("\r\n")[0] == header


@then(parsers.parse('the file\'s time labels are "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    rows = _read_text(lifecycle_context).split("\r\n")[1:]
    assert [row.split(",")[0] for row in rows] == labels.split(", ")


@then(parsers.parse('the file\'s rows are "{rows}"'))
def _(lifecycle_context: LifecycleContext, rows: str) -> None:
    assert _read_text(lifecycle_context).split("\r\n")[1:] == rows.split(", ")
