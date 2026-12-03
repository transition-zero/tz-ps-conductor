"""``NetworkWarehouse.rename``, run against each adapter. A backend that refuses a rename
asserts the refusal in each test, so the refusal is pinned as firmly as the rename."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    NetworkWarehouse,
    ProjectWarehouse,
    VersionConflictError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _series_aggregates
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    SeriesAggregate,
    VersionId,
)

OLD = NetworkKey(project="acme", name="baseline")
NEW = NetworkKey(project="acme", name="central")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _long_values(offset: float = 0.0) -> tuple[float, ...]:
    return tuple(float(index) + offset for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _network(key: NetworkKey, values: tuple[float, ...] | None = None) -> NetworkModel:
    """Its series is long enough to go to a partition."""
    held = values if values is not None else _long_values()
    network = NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(len(held)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=held), check_capability=False)
    return network


def _read_series(networks: NetworkWarehouse, key: NetworkKey) -> tuple[float, ...]:
    held = networks.get_version(key).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}[
        "p"
    ]


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    return networks


def _is_refused(networks: NetworkWarehouse, renames_networks: bool) -> bool:
    """True, having asserted the refusal and that nothing moved, on a backend that
    refuses a rename."""
    if renames_networks:
        return False
    with pytest.raises(NetworkRenameNotSupportedError):
        networks.rename(OLD, NEW.name)
    assert networks.exists(OLD)
    assert not networks.exists(NEW)
    return True


def test_the_record_moves_to_the_new_name_and_keeps_created_at(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    before = stored.get_record(OLD)
    if _is_refused(stored, renames_networks):
        return

    # Act
    renamed = stored.rename(OLD, NEW.name)

    # Assert
    assert renamed.key == NEW
    assert renamed.created_at == before.created_at
    assert stored.get_record(NEW) == renamed


def test_the_old_name_is_gone_and_the_new_one_listed(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return

    # Act
    stored.rename(OLD, NEW.name)

    # Assert
    assert not stored.exists(OLD)
    with pytest.raises(NetworkNotFoundError):
        stored.get_record(OLD)
    assert stored.list("acme") == [NEW]


def test_every_earlier_version_keeps_its_id_and_reads_back_under_the_new_name(
    stored: NetworkWarehouse, renames_networks: bool, keeps_every_version: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return
    edit = _network(OLD, _long_values(5.0))
    stored.update(OLD, edit, "an edit")
    before = stored.list_versions(OLD)

    # Act
    stored.rename(OLD, NEW.name)

    # Assert
    after = stored.list_versions(NEW)
    assert [version.version_id for version in after[: len(before)]] == [
        version.version_id for version in before
    ]
    if keeps_every_version:
        assert [version.title for version in after[len(before) :]] == ["Rename network"]
    else:
        assert len(after) == len(before)
    earliest = before[0].version_id
    assert stored.get_version(NEW, version_id=earliest).network.network_key == NEW
    assert stored.get_record(NEW, version_id=earliest).key == NEW


@pytest.mark.usefixtures("needs_series")
def test_the_numbers_move_with_it(stored: NetworkWarehouse, renames_networks: bool) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return

    # Act
    stored.rename(OLD, NEW.name)

    # Assert
    assert _read_series(stored, NEW) == _long_values()


@pytest.mark.usefixtures("needs_series")
def test_the_stored_aggregates_move_with_it(
    stored: NetworkWarehouse, renames_networks: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The aggregates file sits beside the partitions, so a rename that leaves it behind
    would make the read open the partitions again. The patch turns that into a failure."""
    # Arrange
    if _is_refused(stored, renames_networks):
        return
    stored.rename(OLD, NEW.name)

    def refuse(*args: object, **kwargs: object) -> dict[str, object]:
        raise AssertionError("the read opened a partition")

    monkeypatch.setattr(_series_aggregates, "_read_parquet_aggregates", refuse)

    # Act
    read = stored.read_series_aggregates(NEW, [SeriesAggregate.MEAN])

    # Assert
    held = _long_values()
    assert [number[SeriesAggregate.MEAN] for number in read.aggregates.values()] == [
        sum(held) / len(held)
    ]


def test_the_rename_is_recorded_as_an_alias(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        assert stored.list_aliases() == []
        return
    started = datetime.now(UTC)

    # Act
    stored.rename(OLD, NEW.name)

    # Assert
    [alias] = stored.list_aliases()
    assert alias.model_dump(exclude={"renamed_at"}) == {
        "project": "acme",
        "old_name": "baseline",
        "new_name": "central",
    }
    assert started <= alias.renamed_at <= datetime.now(UTC)


def test_chained_renames_are_each_recorded_in_order(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return

    # Act
    stored.rename(OLD, NEW.name)
    stored.rename(NEW, "apex")

    # Assert
    assert [(alias.old_name, alias.new_name) for alias in stored.list_aliases()] == [
        ("baseline", "central"),
        ("central", "apex"),
    ]


def test_the_old_name_is_free_for_a_new_network(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return
    stored.rename(OLD, NEW.name)

    # Act
    stored.add(_network(OLD, _long_values(9.0)), "create network")

    # Assert
    assert stored.list("acme") == [OLD, NEW]


def test_a_taken_name_is_refused_and_nothing_moves(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    stored.add(_network(NEW), "create network")
    if not renames_networks:
        with pytest.raises(NetworkRenameNotSupportedError):
            stored.rename(OLD, NEW.name)
        return

    # Act
    with pytest.raises(NetworkAlreadyExistsError):
        stored.rename(OLD, NEW.name)

    # Assert
    assert stored.list("acme") == [OLD, NEW]
    assert stored.list_aliases() == []


def test_an_absent_network_is_not_found(
    networks: NetworkWarehouse, projects: ProjectWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name=OLD.project))

    # Act / Assert
    with pytest.raises(NetworkNotFoundError):
        networks.rename(OLD, NEW.name)


def test_the_same_name_writes_nothing(stored: NetworkWarehouse, renames_networks: bool) -> None:
    # Arrange
    before = stored.get_record(OLD)
    if _is_refused(stored, renames_networks):
        return

    # Act
    renamed = stored.rename(OLD, OLD.name)

    # Assert
    assert renamed == before
    assert stored.list_aliases() == []


def test_a_stale_expected_version_is_refused_and_nothing_moves(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return
    current = stored.get_record(OLD).version.version_id

    # Act
    with pytest.raises(VersionConflictError):
        stored.rename(OLD, NEW.name, expected_version_id=VersionId(f"{current}-stale"))

    # Assert
    assert stored.list("acme") == [OLD]


def test_the_current_expected_version_lets_it_through(
    stored: NetworkWarehouse, renames_networks: bool
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return
    current = stored.get_record(OLD).version.version_id

    # Act
    renamed = stored.rename(OLD, NEW.name, expected_version_id=current)

    # Assert
    assert renamed.key == NEW


@pytest.mark.parametrize("new_name", ["", " padded", "a/b"])
def test_a_name_a_network_cannot_take_is_refused(
    stored: NetworkWarehouse, renames_networks: bool, new_name: str
) -> None:
    # Arrange
    if _is_refused(stored, renames_networks):
        return

    # Act / Assert
    with pytest.raises(ValueError):
        stored.rename(OLD, new_name)
    assert stored.list("acme") == [OLD]


def test_a_rename_after_its_project_was_renamed_names_the_project_as_it_is_now(
    stored: NetworkWarehouse, projects: ProjectWarehouse, renames_networks: bool
) -> None:
    # Arrange
    projects.rename("acme", "zenith")
    moved = NetworkKey(project="zenith", name="baseline")
    if not renames_networks:
        with pytest.raises(NetworkRenameNotSupportedError):
            stored.rename(moved, "central")
        return

    # Act
    stored.rename(moved, "central")

    # Assert
    assert stored.list("zenith") == [NetworkKey(project="zenith", name="central")]
    assert [alias.project for alias in stored.list_aliases()] == ["zenith"]


def test_the_project_warehouse_lists_each_project_rename(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    projects.rename("acme", "zenith")
    projects.rename("zenith", "apex")

    # Act
    aliases = projects.list_aliases()

    # Assert
    assert [(alias.old_name, alias.new_name) for alias in aliases] == [
        ("acme", "zenith"),
        ("zenith", "apex"),
    ]
