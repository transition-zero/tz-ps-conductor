"""Run against each adapter through the `views` fixture, so every backend agrees on
what a ViewWarehouse answers, and on what its network and project warehouses do to a
network's views."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from threading import Thread

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    NetworkWarehouse,
    ProjectWarehouse,
    ViewChangedError,
    ViewGuard,
    ViewWarehouse,
)
from tz_ps_models import NetworkKey, NetworkModel, Panel, ProjectModel, View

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


def _build_view(view_id: str, name: str, note: str = "") -> View:
    panel = Panel(id="note", query=None, display={"kind": "text", "note": note})
    return View(
        id=view_id,
        name=name,
        display={},
        revision=f"sent-{view_id}",
        panels=(panel,),
    )


_OVERVIEW = _build_view("default", "Overview")
_COSTS = _build_view("costs", "Costs")
_SEED = (_OVERVIEW,)


def _keep(held: Sequence[View]) -> Sequence[View]:
    return held


def _add_costs(held: Sequence[View]) -> Sequence[View]:
    return [*held, _COSTS]


def _rename_costs(held: Sequence[View]) -> Sequence[View]:
    return [
        view.model_copy(update={"name": "Spend"}) if view.id == "costs" else view for view in held
    ]


def _describe(held: Sequence[View] | None) -> list[tuple[str, str]] | None:
    return None if held is None else [(view.id, view.name) for view in held]


def test_a_network_that_has_saved_none_answers_none(views: ViewWarehouse) -> None:
    assert views.find(_KEY) is None


def test_a_network_that_does_not_exist_answers_none(views: ViewWarehouse) -> None:
    assert views.find(NetworkKey(project="acme", name="absent")) is None


def test_the_first_save_stores_the_seed_with_the_change_applied(
    views: ViewWarehouse,
) -> None:
    # Act
    answered = views.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    assert _describe(answered) == [("default", "Overview"), ("costs", "Costs")]
    assert views.find(_KEY) == tuple(answered)


def test_a_later_save_starts_from_what_is_stored_and_not_from_the_seed(
    views: ViewWarehouse,
) -> None:
    # Arrange
    views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    views.save(_KEY, _rename_costs, seed=(_build_view("other", "Other"),))

    # Assert
    assert _describe(views.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_a_view_reads_back_whole(views: ViewWarehouse) -> None:
    # Act
    views.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    held = views.find(_KEY)
    assert held is not None
    assert held[1].model_dump(exclude={"revision"}) == _COSTS.model_dump(exclude={"revision"})


def test_a_display_reads_back_from_storage_as_it_was_saved(
    views: ViewWarehouse, open_views_again: Callable[[], ViewWarehouse]
) -> None:
    # Arrange
    display = {"needs_results": True, "nested": [1, None, {"key": "value"}]}
    results = _build_view("results", "Results").model_copy(update={"display": display})

    # Act
    views.save(_KEY, lambda held: [*held, results], seed=_SEED)

    # Assert
    held = open_views_again().find(_KEY)
    assert held is not None
    assert [(view.id, view.display) for view in held] == [("default", {}), ("results", display)]


def test_a_save_to_a_network_that_does_not_exist_is_refused_and_stores_nothing(
    views: ViewWarehouse,
) -> None:
    # Arrange
    absent = NetworkKey(project="acme", name="absent")

    # Act
    with pytest.raises(NetworkNotFoundError):
        views.save(absent, _keep, seed=_SEED)

    # Assert
    assert views.find(absent) is None


def test_a_view_answered_as_it_was_held_keeps_its_revision(
    views: ViewWarehouse,
) -> None:
    # Arrange
    first = views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    second = views.save(_KEY, _rename_costs, seed=_SEED)

    # Assert
    assert second[0].revision == first[0].revision == _OVERVIEW.revision


def test_a_view_that_changed_takes_a_new_revision(views: ViewWarehouse) -> None:
    # Arrange
    first = views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    second = views.save(_KEY, _rename_costs, seed=_SEED)

    # Assert
    assert second[1].revision not in (first[1].revision, _COSTS.revision)


def test_a_view_that_is_new_takes_a_revision_of_the_warehouse(
    views: ViewWarehouse,
) -> None:
    # Act
    answered = views.save(_KEY, _add_costs, seed=_SEED)

    # Assert
    assert answered[1].revision != _COSTS.revision


def test_a_save_that_names_the_revision_held_is_stored(views: ViewWarehouse) -> None:
    # Arrange
    first = views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    views.save(_KEY, _rename_costs, seed=_SEED, guard=ViewGuard("costs", first[1].revision))

    # Assert
    assert _describe(views.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_a_save_that_names_a_stale_revision_is_refused_and_writes_nothing(
    views: ViewWarehouse,
) -> None:
    # Arrange
    first = views.save(_KEY, _add_costs, seed=_SEED)
    views.save(_KEY, _rename_costs, seed=_SEED)

    # Act
    with pytest.raises(ViewChangedError):
        views.save(
            _KEY,
            lambda held: [held[0]],
            seed=_SEED,
            guard=ViewGuard("costs", first[1].revision),
        )

    # Assert
    assert _describe(views.find(_KEY)) == [("default", "Overview"), ("costs", "Spend")]


def test_the_first_save_is_guarded_on_the_revision_of_the_seed(
    views: ViewWarehouse,
) -> None:
    # Act
    with pytest.raises(ViewChangedError):
        views.save(_KEY, _add_costs, seed=_SEED, guard=ViewGuard("default", "stale"))
    views.save(_KEY, _add_costs, seed=_SEED, guard=ViewGuard("default", _OVERVIEW.revision))

    # Assert
    assert _describe(views.find(_KEY)) == [("default", "Overview"), ("costs", "Costs")]


def test_a_save_to_one_view_leaves_the_guard_of_another_valid(
    views: ViewWarehouse,
) -> None:
    # Arrange
    first = views.save(_KEY, _add_costs, seed=_SEED)
    views.save(_KEY, _rename_costs, seed=_SEED)

    # Act
    views.save(
        _KEY,
        lambda held: [held[1], held[0]],
        seed=_SEED,
        guard=ViewGuard("default", first[0].revision),
    )

    # Assert
    assert _describe(views.find(_KEY)) == [("costs", "Spend"), ("default", "Overview")]


def test_a_guard_on_a_view_that_is_gone_leaves_the_refusal_to_the_change(
    views: ViewWarehouse,
) -> None:
    # Act
    answered = views.save(_KEY, _keep, seed=_SEED, guard=ViewGuard("gone", "any"))

    # Assert
    assert _describe(answered) == [("default", "Overview")]


def test_what_the_change_raises_is_raised_and_nothing_is_written(
    views: ViewWarehouse,
) -> None:
    # Arrange
    def refuse(held: Sequence[View]) -> Sequence[View]:
        raise LookupError("no such view")

    # Act
    with pytest.raises(LookupError, match="no such view"):
        views.save(_KEY, refuse, seed=_SEED)

    # Assert
    assert views.find(_KEY) is None


def test_a_save_writes_no_version_of_the_network(
    views: ViewWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    before = (networks.get_record(_KEY).version, networks.list_versions(_KEY))

    # Act
    views.save(_KEY, _add_costs, seed=_SEED)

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


def test_a_first_save_overtaken_between_its_read_and_its_write_loses_no_view(
    views: ViewWarehouse, open_views_again: Callable[[], ViewWarehouse]
) -> None:
    # Arrange
    other = open_views_again()
    overtakers: list[Thread] = []

    def add_second() -> None:
        other.save(_KEY, lambda held: [*held, _build_view("second", "Second")], seed=_SEED)

    def add_first(held: Sequence[View]) -> Sequence[View]:
        if not overtakers:
            overtakers.append(_overtake(add_second))
        return [*held, _build_view("first", "First")]

    # Act
    views.save(_KEY, add_first, seed=_SEED)
    overtakers[0].join(timeout=_RACE_SECONDS)

    # Assert
    held = views.find(_KEY)
    assert held is not None
    assert sorted(view.id for view in held) == ["default", "first", "second"]


def test_only_one_of_two_overlapping_saves_that_name_one_revision_is_stored(
    views: ViewWarehouse, open_views_again: Callable[[], ViewWarehouse]
) -> None:
    # Arrange
    read = ViewGuard("default", views.save(_KEY, _keep, seed=_SEED)[0].revision)
    other = open_views_again()
    overtakers: list[Thread] = []
    refusals: list[ViewChangedError] = []

    def build_rename(name: str) -> Callable[[Sequence[View]], Sequence[View]]:
        return lambda held: [held[0].model_copy(update={"name": name})]

    def rename_to_second() -> None:
        try:
            other.save(_KEY, build_rename("Second"), seed=_SEED, guard=read)
        except ViewChangedError as refusal:
            refusals.append(refusal)

    def rename_to_first(held: Sequence[View]) -> Sequence[View]:
        if not overtakers:
            overtakers.append(_overtake(rename_to_second))
        return build_rename("First")(held)

    # Act
    try:
        views.save(_KEY, rename_to_first, seed=_SEED, guard=read)
    except ViewChangedError as refusal:
        refusals.append(refusal)
    overtakers[0].join(timeout=_RACE_SECONDS)

    # Assert
    held = views.find(_KEY)
    assert held is not None
    assert len(refusals) == 1
    assert [view.name for view in held] in (["First"], ["Second"])


def test_a_renamed_network_keeps_its_views(
    views: ViewWarehouse, networks: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    views.save(_KEY, _add_costs, seed=_SEED)
    if not renames_networks:
        with pytest.raises(NetworkRenameNotSupportedError):
            networks.rename(_KEY, _RENAMED.name)
        return

    # Act
    networks.rename(_KEY, _RENAMED.name)

    # Assert
    assert _describe(views.find(_RENAMED)) == [("default", "Overview"), ("costs", "Costs")]
    assert views.find(_KEY) is None


def test_a_network_of_a_renamed_project_keeps_its_views(
    views: ViewWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    projects.rename(_KEY.project, _MOVED.project)

    # Assert
    assert _describe(views.find(_MOVED)) == [("default", "Overview"), ("costs", "Costs")]
    assert views.find(_KEY) is None


def test_a_deleted_network_takes_its_views_with_it(
    views: ViewWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    networks.delete(_KEY)

    # Assert
    assert views.find(_KEY) is None
    _add_network(networks, _KEY)
    assert views.find(_KEY) is None


def test_a_project_deleted_with_its_networks_takes_their_views_with_it(
    views: ViewWarehouse, networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    views.save(_KEY, _add_costs, seed=_SEED)

    # Act
    projects.delete(_KEY.project, cascade=True)

    # Assert
    projects.create(ProjectModel(name=_KEY.project))
    _add_network(networks, _KEY)
    assert views.find(_KEY) is None
