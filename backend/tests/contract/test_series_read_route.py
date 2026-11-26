from __future__ import annotations

import contextlib
import json
import uuid
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    ObjectKey,
    ParameterType,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_testing.paths import REPOSITORY

from tests.support.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    build_client,
    build_client_on,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
    post,
)
from tz_ps_conductor import series_read
from tz_ps_conductor.dependencies import build_logging_config, get_object_store
from tz_ps_conductor.series_patch import STAGING_KEY_PREFIX

_FIXTURE = REPOSITORY / "contracts" / "fixtures" / "wide-series.json"
_NEVER_HELD = "0123456789abcdef"
_ITEM = "loads/p_set/demand"
_FIXED_CORRELATION_ID = uuid.UUID("0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f")

# 600 timesteps is past the 512 values a stored version keeps in its document, so that
# network's series are read from parquet and the 3-timestep one's from the document.
_LONG = 600
_SHORT = 3

_READ_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
    {"component_type": "Load", "name": "demand", "bus": "zone_1"},
    {"component_type": "Load", "name": "spare", "bus": "zone_1"},
)

_NARROWINGS = [
    (_SHORT, "type=loads", {"loads.p_set.demand", "loads.p_set.spare"}),
    (_SHORT, "attribute=p_max_pu", {"generators.p_max_pu.gas", "generators.p_max_pu.wind"}),
    (
        _SHORT,
        "attribute=p_set&attribute=p_min_pu",
        {"loads.p_set.demand", "loads.p_set.spare", "generators.p_min_pu.gas"},
    ),
    (_SHORT, "component=demand&component=wind", {"loads.p_set.demand", "generators.p_max_pu.wind"}),
    (_SHORT, "type=generators&attribute=p_max_pu&component=gas", {"generators.p_max_pu.gas"}),
    (_SHORT, "component=ghost", set()),
    (
        _LONG,
        "attribute=p_set&attribute=p_min_pu",
        {"loads.p_set.demand", "loads.p_set.spare", "generators.p_min_pu.gas"},
    ),
    (_LONG, "type=generators&attribute=p_max_pu&component=gas", {"generators.p_max_pu.gas"}),
]


class _SeriesStubFramework(Framework):
    """A "Tech" at "techs" whose one series field is spelled with brackets."""

    def __init__(self, name: str, field: str) -> None:
        self._name = name
        self._field = field

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        capable = ParameterType(
            name=self._field,
            framework_name=self._name,
            value_type=ValueType.FLOAT,
            series_support=SeriesSupport.OPTIONAL,
            display_name=self._field,
            is_output_field=False,
            kind=AttributeKind.INPUT,
        )
        return (
            ComponentType(
                name="Tech",
                url_token="techs",
                framework_name=self._name,
                parameter_types=(capable,),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(params=["versioned", "unversioned"])
def backend_client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend[request.param])


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client(stack)


def _build_series(count: int) -> dict[str, Any]:
    demand: list[Any] = [index + 0.5 for index in range(count)]
    demand[1] = "Infinity"
    demand[2] = "NaN"
    return {
        "loads": {"p_set": {"demand": demand, "spare": [2.0 * index for index in range(count)]}},
        "generators": {
            "p_max_pu": {"gas": [0.25] * count, "wind": [index / 3 for index in range(count)]},
            "p_min_pu": {"gas": [0.1] * count},
        },
    }


def _write_read_network(client: TestClient, count: int) -> dict[str, Any]:
    """Bus "zone_1", loads "demand" and "spare" and generators "gas" and "wind", each with a
    series; "gas" holds a p_min_pu as well, so a narrowing by attribute keeps a different
    set from a narrowing by type."""
    create_project(client)
    create_network(client, timesteps=[f"t{index}" for index in range(count)])
    for response in add_components(client, _READ_COMPONENTS):
        assert response.status_code == 201, response.text
    written = _build_series(count)
    response = patch_bytes(
        client, f"{network_url()}/series", json.dumps(written).encode("utf-8"), JSON_MEDIA_TYPE
    )
    assert response.status_code == 200, response.text
    return written


def _write_demand_network(client: TestClient) -> None:
    create_project(client)
    create_network(client, timesteps=["t0", "t1"])
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
    )
    for response in add_components(client, bodies):
        assert response.status_code == 201, response.text


def _put(client: TestClient, item: str, values: list[Any]) -> Response:
    response: Response = client.put(f"{network_url()}/series/{item}", json={"values": values})
    return response


def _delete(client: TestClient, item: str) -> Response:
    response: Response = client.delete(f"{network_url()}/series/{item}")
    return response


def _read_version_id(client: TestClient) -> str:
    version_id: str = get(client, network_url()).json()["version_id"]
    return version_id


def _list_held(series: dict[str, Any]) -> set[str]:
    return {
        f"{token}.{attribute}.{name}"
        for token, attributes in series.items()
        for attribute, components in attributes.items()
        for name in components
    }


def _assert_names_version(response: Response, version_id: str) -> None:
    assert response.status_code == 200, response.text
    assert response.json()["version_id"] == version_id
    assert response.headers["ETag"] == f'"{version_id}"'


def _assert_no_staged_object() -> None:
    held = list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))
    assert held == []


def _fail_every_series_query(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(series_read, "_build_series_query", lambda: "SELECT * FROM no_such_table")


def _assert_internal_error(response: Response) -> None:
    assert response.status_code == 500, response.text
    assert response.json()["type"] == "/problems/internal-error"


@pytest.mark.parametrize(("count", "query", "held"), _NARROWINGS)
def test_a_read_narrows_by_type_attribute_and_component_on_each_warehouse_kind(
    backend_client: TestClient, count: int, query: str, held: set[str]
) -> None:
    # Arrange
    _write_read_network(backend_client, count)

    # Act
    response = get(backend_client, f"{network_url()}/series?{query}")

    # Assert
    assert response.status_code == 200, response.text
    assert _list_held(response.json()["series"]) == held


def test_a_read_at_the_current_version_names_it_on_each_warehouse_kind(
    backend_client: TestClient,
) -> None:
    # Arrange
    written = _write_read_network(backend_client, _SHORT)
    version_id = _read_version_id(backend_client)

    # Act
    response = get(backend_client, f"{network_url()}/series?version={version_id}")

    # Assert
    _assert_names_version(response, version_id)
    assert response.json()["series"] == written


@pytest.mark.parametrize("count", [_SHORT, _LONG])
def test_the_index_gives_every_series_its_length_on_each_warehouse_kind(
    backend_client: TestClient, count: int
) -> None:
    # Arrange
    written = _write_read_network(backend_client, count)

    # Act
    response = get(backend_client, f"{network_url()}/series:index")

    # Assert
    _assert_names_version(response, _read_version_id(backend_client))
    assert response.json()["series"] == {
        token: {
            attribute: {name: len(values) for name, values in components.items()}
            for attribute, components in attributes.items()
        }
        for token, attributes in written.items()
    }


@pytest.mark.parametrize("read", ["series", "series:index"])
def test_a_read_at_a_version_never_held_is_404_on_each_warehouse_kind(
    backend_client: TestClient, read: str
) -> None:
    # Arrange
    _write_read_network(backend_client, _SHORT)

    # Act
    response = get(backend_client, f"{network_url()}/{read}?version={_NEVER_HELD}")

    # Assert
    assert response.status_code == 404, response.text
    assert response.json()["type"] == "/problems/version-not-found"


def test_a_put_series_reads_back_in_one_new_version_on_each_warehouse_kind(
    backend_client: TestClient,
) -> None:
    # Arrange
    _write_demand_network(backend_client)
    before = _read_version_id(backend_client)

    # Act
    written = _put(backend_client, _ITEM, [30.0, "Infinity"])
    read = get(backend_client, f"{network_url()}/series/{_ITEM}")

    # Assert
    version_id = _read_version_id(backend_client)
    assert version_id != before
    _assert_names_version(written, version_id)
    _assert_names_version(read, version_id)
    assert (read.json()["values"], read.json()["timesteps"]) == ([30.0, "Infinity"], ["t0", "t1"])


def test_a_delete_leaves_the_attribute_unset_on_each_warehouse_kind(
    backend_client: TestClient,
) -> None:
    # Arrange
    _write_demand_network(backend_client)
    _put(backend_client, _ITEM, [30.0, 20.0])

    # Act
    response = _delete(backend_client, _ITEM)

    # Assert
    _assert_names_version(response, _read_version_id(backend_client))
    loads = get(backend_client, f"{network_url()}/components/loads?name_prefix=demand")
    assert loads.status_code == 200, loads.text
    assert [load.get("p_set") for load in loads.json()["items"]] == [None]
    assert get(backend_client, f"{network_url()}/series:index").json()["series"] == {}
    read = get(backend_client, f"{network_url()}/series/{_ITEM}")
    assert read.status_code == 404, read.text
    assert read.json()["type"] == "/problems/series-not-found"


def test_the_sheet_is_the_fixture_csv_on_each_warehouse_kind(backend_client: TestClient) -> None:
    # Arrange
    fixture = json.loads(_FIXTURE.read_text(encoding="utf-8"))
    create_project(backend_client)
    create_network(backend_client, timesteps=fixture["timesteps"])
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        *(
            {"component_type": "Generator", "name": name, "bus": "zone_1"}
            for name in fixture["components"]
        ),
    )
    for added in add_components(backend_client, bodies):
        assert added.status_code == 201, added.text
    patch = {fixture["type"]: {fixture["attribute"]: fixture["series"]}}
    written = patch_bytes(
        backend_client,
        f"{network_url()}/series",
        json.dumps(patch).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert written.status_code == 200, written.text

    # Act
    response = post(
        backend_client,
        f"{network_url()}/series:csv",
        {
            "type": fixture["type"],
            "attribute": fixture["attribute"],
            "components": fixture["components"],
            "version": _read_version_id(backend_client),
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.content == fixture["csv"].encode("utf-8")


def test_a_read_leaves_no_staged_object(client: TestClient) -> None:
    # Arrange
    _write_read_network(client, _SHORT)

    # Act
    response = get(client, f"{network_url()}/series")

    # Assert
    assert response.status_code == 200, response.text
    _assert_no_staged_object()


def test_a_read_whose_query_fails_answers_a_problem_and_leaves_no_staged_object(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _write_read_network(client, _SHORT)
    _fail_every_series_query(monkeypatch)

    # Act
    response = get(client, f"{network_url()}/series")

    # Assert
    _assert_internal_error(response)
    _assert_no_staged_object()


class _SeriesReadBrokeError(Exception):
    pass


def test_a_read_that_breaks_after_its_first_chunk_logs_the_failure_with_its_correlation_id(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _write_read_network(client, _SHORT)
    rendered = series_read._iterate_series_json

    def break_after_the_first(found: Any) -> Iterator[bytes]:
        chunks = rendered(found)
        yield next(chunks)
        raise _SeriesReadBrokeError("the stream broke")

    monkeypatch.setattr(series_read, "_iterate_series_json", break_after_the_first)
    monkeypatch.setattr("tz_ps_http.correlation.uuid.uuid4", lambda: _FIXED_CORRELATION_ID)

    # Act
    # Whether the client re-raises a failure inside a streamed body is the test client's
    # choice, not the app's; the log is what this checks.
    with contextlib.suppress(_SeriesReadBrokeError):
        get(client, f"{network_url()}/series")

    # Assert
    log_file = build_logging_config().file
    assert log_file is not None
    assert log_file.path is not None
    lines = Path(log_file.path).read_text(encoding="utf-8").splitlines()
    named = [
        index
        for index, line in enumerate(lines)
        if " ERROR tz_ps_http" in line and f"[request={_FIXED_CORRELATION_ID}]" in line
    ]
    assert named, lines
    assert lines[named[0] + 1].startswith("Traceback"), lines


def test_every_item_request_leaves_no_staged_object(client: TestClient) -> None:
    # Arrange
    _write_demand_network(client)

    # Act
    responses = [
        _put(client, _ITEM, [30.0, 20.0]),
        get(client, f"{network_url()}/series/{_ITEM}"),
        _put(client, _ITEM, [30.0]),
        _delete(client, _ITEM),
    ]

    # Assert
    assert [response.status_code for response in responses] == [200, 200, 422, 200]
    _assert_no_staged_object()


def test_an_item_read_whose_query_fails_answers_a_problem_and_leaves_no_staged_object(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _write_demand_network(client)
    _put(client, _ITEM, [30.0, "Infinity"])
    _fail_every_series_query(monkeypatch)

    # Act
    response = get(client, f"{network_url()}/series/{_ITEM}")

    # Assert
    _assert_internal_error(response)
    _assert_no_staged_object()


def test_a_download_leaves_no_staged_object(client: TestClient) -> None:
    # Arrange
    _write_read_network(client, _SHORT)

    # Act
    response = post(
        client,
        f"{network_url()}/series:csv",
        {
            "type": "loads",
            "attribute": "p_set",
            "components": ["demand", "spare"],
            "version": _read_version_id(client),
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    _assert_no_staged_object()


def test_a_bracketed_attribute_and_a_name_holding_at_and_slash_are_reachable(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stub = _SeriesStubFramework("stub-fw", "flow_cap_max[carriers=power]")
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    create_project(client)
    created = create_network(client, framework="stub-fw", timesteps=["t0", "t1"])
    assert created.status_code == 201, created.text
    added = post(
        client,
        f"{network_url()}/components/techs",
        {"component_type": "Tech", "name": "ccgt@region1/a"},
    )
    assert added.status_code == 201, added.text
    item = "techs/flow_cap_max%5Bcarriers%3Dpower%5D/ccgt%40region1%2Fa"

    # Act
    written = _put(client, item, [0.5, 1.0])
    index = get(client, f"{network_url()}/series:index")
    read = get(client, f"{network_url()}/series/{item}")
    removed = _delete(client, item)
    emptied = get(client, f"{network_url()}/series:index")

    # Assert
    assert written.status_code == 200, written.text
    assert _list_held(index.json()["series"]) == {
        "techs.flow_cap_max[carriers=power].ccgt@region1/a"
    }
    assert read.json()["values"] == [0.5, 1.0]
    assert removed.status_code == 200, removed.text
    assert emptied.json()["series"] == {}
