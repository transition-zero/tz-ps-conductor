from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import tz_ps_models.query_answers as query_answers
from fastapi.testclient import TestClient
from tz_ps_models import (
    TIME_KEY,
    GroupedValues,
    NetworkKey,
    OverTime,
    PanelQuery,
    ValueQuery,
    VersionId,
)
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import build_answer_key, parse_stored_grouped_values
from tz_ps_models.query_body import GroupLimit, TimeWindow

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    add_components,
    build_client,
    create_network,
    create_project,
    network_url,
    patch,
    use_storage,
)
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.project import Project
from tz_ps_conductor.read_limits import ReadBudget
from tz_ps_conductor.value_queries import PlannedValues

_TIMESTEPS = ("s0", "s1", "s2")
_GENERATORS = (
    ("g1", "gas", [1.0, 0.5, 0.5]),
    ("g2", "wind", [0.5, 0.5, 1.0]),
)
_QUERY_PATH = f"{network_url()}/values:query"
_BARE_BODY = {
    "expression": "Generator.p_max_pu",
    "group_by": ["carrier"],
    "over_time": "sum",
}
_BARE_QUERY = ValueQuery(
    expression="Generator.p_max_pu", group_by=("carrier",), over_time=OverTime.SUM
)
"""The query ``_BARE_BODY`` asks for, built as ``build_answer_key``'s own tests build one,
so a digest the route works out from another canonical form finds no stored answer."""

_NO_RUN_VALUES = ""
"""What ``read_run_values_revision`` answers for every version in this module: only a solve
or a measures write gives a version run values."""

_MOVED_RUN_VALUES = "measures/run-1"
"""The revision a version's run values would move to once a measures write gave it some."""

_SAVED_PANELS = (
    pytest.param(
        PanelQuery(
            component_type="Generator",
            expression="Generator.p_max_pu",
            group_by=["carrier"],
            over_time=OverTime.SUM,
            limits={"carrier": GroupLimit(count=1, other=True)},
        ),
        id="a-chart-by-category-saves-its-group-limit",
    ),
    pytest.param(
        PanelQuery(
            component_type="Generator",
            expression="Generator.p_max_pu",
            group_by=[TIME_KEY, "carrier"],
            split_by_sign=True,
            time=TimeWindow(offset=1, limit=2),
        ),
        id="a-chart-over-time-saves-its-window",
    ),
)
"""A panel holds a group limit or a saved window, never both: a group limit belongs to a
chart whose x axis is a category, and such a chart takes its window from the page."""


@pytest.fixture
def api_client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    use_storage(monkeypatch, default_storage)
    # The answers job fires at start and reads and stores the same panels, so a test that
    # counts the route's reads or writes would count the job's as well on a slow runner.
    start = dependencies.start_runner
    monkeypatch.setattr(
        dependencies,
        "start_runner",
        lambda **_: start(submits_the_jobs_due_at_start=False),
    )
    with ExitStack() as stack:
        yield build_client(stack)


@pytest.fixture
def formula_reads(monkeypatch: pytest.MonkeyPatch) -> list[PlannedValues]:
    """Each plan whose formulas were worked out, so a request answered from the store
    records none."""
    read = Project.read_planned_values
    answered: list[PlannedValues] = []

    def record(self: Project, planned: PlannedValues) -> GroupedValues:
        answered.append(planned)
        return read(self, planned)

    monkeypatch.setattr(Project, "read_planned_values", record)
    return answered


@pytest.fixture
def planned_reads(monkeypatch: pytest.MonkeyPatch) -> list[PlannedValues]:
    """Every plan the route made, answered from the store or worked out."""
    read_plan = Project.read_value_plan
    planned: list[PlannedValues] = []

    def record(self: Project, *arguments: Any, **named: Any) -> PlannedValues:
        made = read_plan(self, *arguments, **named)
        planned.append(made)
        return made

    monkeypatch.setattr(Project, "read_value_plan", record)
    return planned


@pytest.fixture
def reserved_bytes(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The bytes of each read the route ran under the budget."""
    run_read = ReadBudget.run_read
    reserved: list[int] = []

    async def record(self: ReadBudget, size_bytes: int, read: Callable[[], Any]) -> Any:
        reserved.append(size_bytes)
        return await run_read(self, size_bytes, read)

    monkeypatch.setattr(ReadBudget, "run_read", record)
    return reserved


def test_an_answer_read_from_the_store_reserves_the_bytes_the_plan_asks_for(
    api_client: TestClient,
    formula_reads: list[PlannedValues],
    planned_reads: list[PlannedValues],
    reserved_bytes: list[int],
) -> None:
    """A stored answer holds as many numbers as a worked out one, and this process parses
    and serialises every one of them."""
    _create_a_network_with_series(api_client)
    assert api_client.post(_QUERY_PATH, json=_BARE_BODY).status_code == 200
    formula_reads.clear()
    planned_reads.clear()
    reserved_bytes.clear()

    second = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    assert second.status_code == 200, second.text
    assert not formula_reads, "the second request worked the formula out again"
    assert reserved_bytes == [planned_reads[0].reservation_bytes]


def test_the_route_guards_its_write_on_the_run_values_its_answer_came_from(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A measures write drops a version's answers and then writes the values, so a request
    that read the older values must not store its answer after that write."""
    # Arrange
    _create_a_network_with_series(api_client)
    networks = get_warehouse().networks
    guards: list[str | None] = []
    write = networks.write_query_answers

    def record(
        key: NetworkKey,
        answers: dict[str, str],
        *,
        version_id: VersionId,
        expected_run_values: str | None = None,
    ) -> None:
        guards.append(expected_run_values)
        write(key, answers, version_id=version_id, expected_run_values=expected_run_values)

    monkeypatch.setattr(networks, "write_query_answers", record)

    # Act
    answered = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    # Assert
    assert answered.status_code == 200, answered.text
    held = networks.read_run_values_revision(
        NetworkKey(project=PROJECT, name=NETWORK),
        version_id=VersionId(answered.json()["version_id"]),
    )
    assert guards == [held]


def test_the_route_stores_its_answer_under_the_digest_of_the_query_it_was_sent(
    api_client: TestClient,
) -> None:
    _create_a_network_with_series(api_client)

    answered = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    assert answered.status_code == 200, answered.text
    held = _find_stored_answer(_BARE_QUERY, answered.json()["version_id"], _NO_RUN_VALUES)
    assert held is not None, "the version holds no answer under the query's digest"
    assert parse_stored_grouped_values(held) is not None


@pytest.mark.parametrize("panel", _SAVED_PANELS)
def test_the_route_stores_its_answer_under_the_digest_of_the_panel_a_client_saved(
    api_client: TestClient, panel: PanelQuery
) -> None:
    """The one join the browser cannot prove: the digest of a saved panel, through the
    shared conversion, is the digest the route files its answer under."""
    _create_a_network_with_series(api_client)

    answered = api_client.post(_QUERY_PATH, json=_build_sent_body(panel))

    assert answered.status_code == 200, answered.text
    held = _find_stored_answer(
        build_value_query(panel), answered.json()["version_id"], _NO_RUN_VALUES
    )
    assert held is not None, "the route filed its answer under another digest"


def test_a_second_request_for_one_query_reads_the_answer_the_first_stored(
    api_client: TestClient, formula_reads: list[PlannedValues]
) -> None:
    _create_a_network_with_series(api_client)
    first = api_client.post(_QUERY_PATH, json=_BARE_BODY)
    assert first.status_code == 200, first.text
    formula_reads.clear()

    second = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    assert not formula_reads, "the second request worked the formula out again"
    assert second.json() == first.json()
    assert second.headers["ETag"] == first.headers["ETag"]


def test_a_request_with_page_conditions_does_not_read_the_bare_answer(
    api_client: TestClient, formula_reads: list[PlannedValues]
) -> None:
    _create_a_network_with_series(api_client)
    bare = api_client.post(_QUERY_PATH, json=_BARE_BODY)
    assert bare.status_code == 200, bare.text
    formula_reads.clear()

    filtered = api_client.post(_QUERY_PATH, json={**_BARE_BODY, "page_conditions": _WIND_ONLY})

    assert filtered.status_code == 200, filtered.text
    assert formula_reads, "the filtered request was answered from the bare query's answer"
    assert filtered.json()["series"] != bare.json()["series"]


def test_the_limit_and_not_the_answer_size_keeps_an_answer_out_of_the_store(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _create_a_network_with_series(api_client)
    monkeypatch.setattr(query_answers, "MAX_STORED_ANSWER_NUMBERS", 1)

    answered = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    assert answered.status_code == 200, answered.text
    assert _find_stored_answer(_BARE_QUERY, answered.json()["version_id"], _NO_RUN_VALUES) is None


def test_each_starting_panel_reads_back_the_answer_its_live_request_gave(
    api_client: TestClient, formula_reads: list[PlannedValues]
) -> None:
    """The join the prefill job rests on: for every panel a new network opens with, the
    answer the store gives is the answer the formula gives. A panel whose numbers a stored
    answer could not carry, such as a window or a limit the codec drops, would show one set
    of numbers before the job ran and another after."""
    # Arrange
    _create_a_network_with_series(api_client)
    compared = 0

    for panel in _list_starting_panels():
        # Act
        body = _build_sent_body(panel)
        live = api_client.post(_QUERY_PATH, json=body)
        if live.status_code != 200:
            continue
        formula_reads.clear()
        stored = api_client.post(_QUERY_PATH, json=body)

        # Assert
        assert not formula_reads, f"{panel.expression} was worked out again, not read back"
        assert stored.json() == live.json(), f"{panel.expression} reads back other numbers"
        compared += 1

    assert compared >= 10, f"only {compared} starting panels were answered on this network"


def _list_starting_panels() -> list[PanelQuery]:
    """Every panel of every starting view PyPSA ships, as a client saves it."""
    views = PyPSAFramework().starting_views.build_for_timesteps(_TIMESTEPS)
    return [panel.query for view in views for panel in view.panels if panel.query is not None]


_WIND_ONLY = [{"key": "carrier", "operator": "in", "values": ["wind"]}]


def _create_a_network_with_series(client: TestClient) -> None:
    assert create_project(client).is_success
    assert create_network(client, timesteps=_TIMESTEPS).is_success
    bodies: tuple[dict[str, Any], ...] = (
        {"component_type": "Bus", "name": "b1"},
        *(
            {
                "component_type": "Generator",
                "name": name,
                "carrier": carrier,
                "bus": "b1",
                "p_nom": 10.0,
            }
            for name, carrier, _ in _GENERATORS
        ),
    )
    for response in add_components(client, bodies):
        assert response.is_success, response.text
    series = {name: values for name, _, values in _GENERATORS}
    written = patch(client, f"{network_url()}/series", {"generators": {"p_max_pu": series}})
    assert written.is_success, written.text


def _build_sent_body(panel: PanelQuery) -> dict[str, Any]:
    """A saved panel as the client sends it: every part it holds, less the component type a
    value query reads from the formula."""
    return panel.model_dump(mode="json", exclude={"component_type"})


def _find_stored_answer(query: ValueQuery, version_id: str, run_values_revision: str) -> str | None:
    key = NetworkKey(project=PROJECT, name=NETWORK)
    networks = get_warehouse().networks
    record = networks.get_record(key, version_id=VersionId(version_id))
    return networks.find_query_answer(
        key,
        build_answer_key(record, query, run_values_revision),
        version_id=VersionId(version_id),
    )


def _move_the_run_values(monkeypatch: pytest.MonkeyPatch) -> None:
    """Puts the one effect a measures write has on a read in place: the version keeps its
    id, and the revision of its run values moves. The write itself needs a solve."""
    networks = get_warehouse().networks
    monkeypatch.setattr(
        networks, "read_run_values_revision", lambda *arguments, **named: _MOVED_RUN_VALUES
    )


def test_an_answer_of_the_run_values_as_they_were_is_not_read_back(
    api_client: TestClient, formula_reads: list[PlannedValues], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A measures write moves a version's run values and keeps its id, and it drops the
    version's answers in a second step. A stop between the two steps leaves those answers
    readable, so the key an answer is held under must name the values it came from."""
    # Arrange
    _create_a_network_with_series(api_client)
    first = api_client.post(_QUERY_PATH, json=_BARE_BODY)
    assert first.status_code == 200, first.text
    version_id = first.json()["version_id"]
    assert _find_stored_answer(_BARE_QUERY, version_id, _NO_RUN_VALUES) is not None
    formula_reads.clear()
    _move_the_run_values(monkeypatch)

    # Act
    second = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    # Assert
    assert second.status_code == 200, second.text
    assert formula_reads, "the request answered from the values as they were"
    assert _find_stored_answer(_BARE_QUERY, version_id, _NO_RUN_VALUES) is not None, (
        "nothing holds the earlier answer, so the read above proves nothing about the key"
    )


def test_the_route_reads_the_run_values_revision_before_the_document_it_plans_from(
    api_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The plan reads the version's measures out of its document, so the guard's revision
    must come from before that read. A measures write in between would otherwise leave an
    answer of the older measures stored under the revision the write moved to."""
    # Arrange
    _create_a_network_with_series(api_client)
    networks = get_warehouse().networks
    reads: list[str] = []
    read_revision = networks.read_run_values_revision
    get_document = networks.get_document

    def record_revision(*arguments: Any, **named: Any) -> str:
        reads.append("revision")
        return read_revision(*arguments, **named)

    def record_document(*arguments: Any, **named: Any) -> Any:
        reads.append("document")
        return get_document(*arguments, **named)

    monkeypatch.setattr(networks, "read_run_values_revision", record_revision)
    monkeypatch.setattr(networks, "get_document", record_document)

    # Act
    answered = api_client.post(_QUERY_PATH, json=_BARE_BODY)

    # Assert
    assert answered.status_code == 200, answered.text
    assert reads.index("revision") < reads.index("document")
