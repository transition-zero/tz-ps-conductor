"""Run against each adapter through the `dashboards` fixture, so every backend agrees on
what a DashboardWarehouse answers, and on what its network and project warehouses do to a
network's dashboards."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from threading import Thread

import pytest
from tz_ps_datawarehouse import (
    DashboardChangedError,
    DashboardGuard,
    DashboardWarehouse,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    NetworkWarehouse,
    ProjectWarehouse,
)
from tz_ps_models import Dashboard, NetworkKey, NetworkModel, ProjectModel, TextCard

_RACE_SECONDS = 30.0
"""Upper bound on how long a test waits for an overtaking save to end."""

_OVERTAKE_SECONDS = 1.0
"""How long a save waits, inside its change, for the one that overtakes it."""

_KEY = NetworkKey(project="acme", name="baseline")
_RENAMED = NetworkKey(project="acme", name="central")
_MOVED = NetworkKey(project="apex", name="baseline")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture(autouse=True)
def _network_exists(networks: NetworkWarehouse, projects: ProjectWarehouse) -> None:
    projects.create(ProjectModel(name=_KEY.project))
    _add_network(networks, _KEY)


def _add_network(networks: NetworkWarehouse, key: NetworkKey) -> None:
    networks.add(
        NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa"), "create"
    )


def _build_dashboard(dashboard_id: str, name: str, note: str = "") -> Dashboard:
    card = TextCard(id="note", kind="text", cols=6, rows=2, heading="Heading", note=note)
    return Dashboard(
        id=dashboard_id,
        name=name,
        is_default=False,
        needs_results=False,
        revision=f"sent-{dashboard_id}",
        cards=(card,),
    )


_OVERVIEW = _build_dashboard("default", "Overview")
_COSTS = _build_dashboard("costs", "Costs")
_SEED = (_OVERVIEW,)


def _keep(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
    return held


def _add_costs(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
    return [*held, _COSTS]


def _rename_costs(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
    return [
        dashboard.model_copy(update={"name": "Spend"}) if dashboard.id == "costs" else dashboard
        for dashboard in held
    ]


def _describe(held: Sequence[Dashboard] | None) -> list[tuple[str, str]] | None:
    return None if held is None else [(dashboard.id, dashboard.name) for dashboard in held]


def test_a_network_that_has_saved_none_answers_none(dashboards: DashboardWarehouse) -> None:
    assert dashboards.find(_KEY) is None


def test_a_network_that_does_not_exist_answers_none(dashboards: DashboardWarehouse) -> None:
    assert dashboards.find(NetworkKey(project="acme", name="absent")) is None


def test_the_first_save_stores_the_seed_with_the_change_applied(
    dashboards: DashboardWarehouse,
) -> None:
    # Act
    answered = dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    assert _describe(answered) == [("default", "Overview"), ("costs", "Costs")]
    assert dashboards.find(_KEY) == tuple(answered)


def test_a_later_save_starts_from_what_is_stored_and_not_from_the_seed(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    dashboards.save(_KEY, _rename_costs, seed=(_build_dashboard("other", "Other"),))

    # Assert
    assert _describe(dashboards.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_a_dashboard_reads_back_whole(dashboards: DashboardWarehouse) -> None:
    # Act
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    held = dashboards.find(_KEY)
    assert held is not None
    assert held[1].model_dump(exclude={"revision"}) == _COSTS.model_dump(exclude={"revision"})


def test_needs_results_reads_back_from_storage(
    dashboards: DashboardWarehouse, open_dashboards_again: Callable[[], DashboardWarehouse]
) -> None:
    # Arrange
    results = _build_dashboard("results", "Results").model_copy(update={"needs_results": True})

    # Act
    dashboards.save(_KEY, lambda held: [*held, results], seed=_SEED)

    # Assert
    held = open_dashboards_again().find(_KEY)
    assert held is not None
    assert [(dashboard.id, dashboard.needs_results) for dashboard in held] == [
        ("default", False),
        ("results", True),
    ]


def test_a_save_to_a_network_that_does_not_exist_is_refused_and_stores_nothing(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    absent = NetworkKey(project="acme", name="absent")

    # Act
    with pytest.raises(NetworkNotFoundError):
        dashboards.save(absent, _keep, seed=_SEED)

    # Assert
    assert dashboards.find(absent) is None


def test_a_dashboard_answered_as_it_was_held_keeps_its_revision(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    first = dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    second = dashboards.save(_KEY, _rename_costs, seed=_SEED)

    # Assert
    assert second[0].revision == first[0].revision == _OVERVIEW.revision


def test_a_dashboard_that_changed_takes_a_new_revision(dashboards: DashboardWarehouse) -> None:
    # Arrange
    first = dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    second = dashboards.save(_KEY, _rename_costs, seed=_SEED)

    # Assert
    assert second[1].revision not in (first[1].revision, _COSTS.revision)


def test_a_dashboard_that_is_new_takes_a_revision_of_the_warehouse(
    dashboards: DashboardWarehouse,
) -> None:
    # Act
    answered = dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    assert answered[1].revision != _COSTS.revision


def test_a_save_that_names_the_revision_held_is_stored(dashboards: DashboardWarehouse) -> None:
    # Arrange
    first = dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    dashboards.save(
        _KEY, _rename_costs, seed=_SEED, guard=DashboardGuard("costs", first[1].revision)
    )

    # Assert
    assert _describe(dashboards.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_a_save_that_names_a_stale_revision_is_refused_and_writes_nothing(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    first = dashboards.save(_KEY, _add_costs, seed=_SEED)
    dashboards.save(_KEY, _rename_costs, seed=_SEED)

    # Act
    with pytest.raises(DashboardChangedError):
        dashboards.save(
            _KEY,
            lambda held: [held[0]],
            seed=_SEED,
            guard=DashboardGuard("costs", first[1].revision),
        )

    # Assert
    assert _describe(dashboards.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_the_first_save_is_guarded_on_the_revision_of_the_seed(
    dashboards: DashboardWarehouse,
) -> None:
    # Act
    with pytest.raises(DashboardChangedError):
        dashboards.save(_KEY, _add_costs, seed=_SEED, guard=DashboardGuard("default", "stale"))
    dashboards.save(
        _KEY, _add_costs, seed=_SEED, guard=DashboardGuard("default", _OVERVIEW.revision)
    )

    # Assert
    assert _describe(dashboards.find(_KEY)) == [("default", "Overview"), ("costs", "Costs")]


def test_a_save_to_one_dashboard_leaves_the_guard_of_another_valid(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    first = dashboards.save(_KEY, _add_costs, seed=_SEED)
    dashboards.save(_KEY, _rename_costs, seed=_SEED)

    # Act
    dashboards.save(
        _KEY,
        lambda held: [held[1], held[0]],
        seed=_SEED,
        guard=DashboardGuard("default", first[0].revision),
    )

    # Assert
    assert _describe(dashboards.find(_KEY)) == [("costs", "Spend"), ("default", "Overview")]


def test_a_guard_on_a_dashboard_that_is_gone_leaves_the_refusal_to_the_change(
    dashboards: DashboardWarehouse,
) -> None:
    # Act
    answered = dashboards.save(_KEY, _keep, seed=_SEED, guard=DashboardGuard("gone", "any"))

    # Assert
    assert _describe(answered) == [("default", "Overview")]


def test_what_the_change_raises_is_raised_and_nothing_is_written(
    dashboards: DashboardWarehouse,
) -> None:
    # Arrange
    def refuse(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        raise LookupError("no such dashboard")

    # Act
    with pytest.raises(LookupError, match="no such dashboard"):
        dashboards.save(_KEY, refuse, seed=_SEED)

    # Assert
    assert dashboards.find(_KEY) is None


def test_a_save_writes_no_version_of_the_network(
    dashboards: DashboardWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    before = (networks.get_record(_KEY).version, networks.list_versions(_KEY))

    # Act
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    assert (networks.get_record(_KEY).version, networks.list_versions(_KEY)) == before


def _overtake(overtaking: Callable[[], object]) -> Thread:
    """Starts ``overtaking`` from inside a save's change, after that save has read and
    before it writes, and waits for it. A store that lets one save in at a time holds the
    overtaker out until the first has written, and the wait then runs out."""
    thread = Thread(target=overtaking)
    thread.start()
    thread.join(timeout=_OVERTAKE_SECONDS)
    return thread


def test_a_first_save_overtaken_between_its_read_and_its_write_loses_no_dashboard(
    dashboards: DashboardWarehouse, open_dashboards_again: Callable[[], DashboardWarehouse]
) -> None:
    # Arrange
    other = open_dashboards_again()
    overtakers: list[Thread] = []

    def add_second() -> None:
        other.save(_KEY, lambda held: [*held, _build_dashboard("second", "Second")], seed=_SEED)

    def add_first(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        if not overtakers:
            overtakers.append(_overtake(add_second))
        return [*held, _build_dashboard("first", "First")]

    # Act
    dashboards.save(_KEY, add_first, seed=_SEED)
    overtakers[0].join(timeout=_RACE_SECONDS)

    # Assert
    held = dashboards.find(_KEY)
    assert held is not None
    assert sorted(dashboard.id for dashboard in held) == ["default", "first", "second"]


def test_only_one_of_two_overlapping_saves_that_name_one_revision_is_stored(
    dashboards: DashboardWarehouse, open_dashboards_again: Callable[[], DashboardWarehouse]
) -> None:
    # Arrange
    read = DashboardGuard("default", dashboards.save(_KEY, _keep, seed=_SEED)[0].revision)
    other = open_dashboards_again()
    overtakers: list[Thread] = []
    refusals: list[DashboardChangedError] = []

    def build_rename(name: str) -> Callable[[Sequence[Dashboard]], Sequence[Dashboard]]:
        return lambda held: [held[0].model_copy(update={"name": name})]

    def rename_to_second() -> None:
        try:
            other.save(_KEY, build_rename("Second"), seed=_SEED, guard=read)
        except DashboardChangedError as refusal:
            refusals.append(refusal)

    def rename_to_first(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        if not overtakers:
            overtakers.append(_overtake(rename_to_second))
        return build_rename("First")(held)

    # Act
    try:
        dashboards.save(_KEY, rename_to_first, seed=_SEED, guard=read)
    except DashboardChangedError as refusal:
        refusals.append(refusal)
    overtakers[0].join(timeout=_RACE_SECONDS)

    # Assert
    held = dashboards.find(_KEY)
    assert held is not None
    assert len(refusals) == 1
    assert [dashboard.name for dashboard in held] in (["First"], ["Second"])


def test_a_renamed_network_keeps_its_dashboards(
    dashboards: DashboardWarehouse, networks: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    dashboards.save(_KEY, _add_costs, seed=_SEED)
    if not renames_networks:
        with pytest.raises(NetworkRenameNotSupportedError):
            networks.rename(_KEY, _RENAMED.name)
        return

    # Act
    networks.rename(_KEY, _RENAMED.name)

    # Assert
    assert _describe(dashboards.find(_RENAMED)) == [("default", "Overview"), ("costs", "Costs")]
    assert dashboards.find(_KEY) is None


def test_a_network_of_a_renamed_project_keeps_its_dashboards(
    dashboards: DashboardWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    projects.rename(_KEY.project, _MOVED.project)

    # Assert
    assert _describe(dashboards.find(_MOVED)) == [("default", "Overview"), ("costs", "Costs")]
    assert dashboards.find(_KEY) is None


def test_a_deleted_network_takes_its_dashboards_with_it(
    dashboards: DashboardWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    networks.delete(_KEY)

    # Assert
    assert dashboards.find(_KEY) is None
    _add_network(networks, _KEY)
    assert dashboards.find(_KEY) is None


def test_a_project_deleted_with_its_networks_takes_their_dashboards_with_it(
    dashboards: DashboardWarehouse, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    dashboards.save(_KEY, _add_costs, seed=_SEED)

    # Act
    projects.delete(_KEY.project, cascade=True)

    # Assert
    projects.create(ProjectModel(name=_KEY.project))
    _add_network(networks, _KEY)
    assert dashboards.find(_KEY) is None
