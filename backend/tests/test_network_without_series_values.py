"""A network read without its series' values: an edit through the fluent methods, saved as a
change of components.

600 timesteps is past the 512 values a stored version keeps in its document, so on git and
JSON the series sit in parquet.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import (
    ComponentsChange,
    ProjectNotFoundError,
    PutComponent,
    VersionConflictError,
    VersionNotFoundError,
    WarehouseKind,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    CustomConstraint,
    DerivedValue,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    SeriesIdentity,
    ValueKind,
    VersionId,
    VersionInfo,
)
from tz_ps_models.errors import InvalidNetworkValuesError
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_testing.held_statements import set_duckdb_refusal_outside_held_statements

from tz_ps_conductor import Network, Project
from tz_ps_conductor.component_edits import ComponentEdit, ComponentEditKind
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_conductor.errors import (
    ComponentEditRefusedError,
    ComponentsNotReadError,
    SeriesValuesNotReadError,
)

_COUNT = 600

_GAS = ComponentKey(name="gas", component_type="Generator")

_WIND = ComponentKey(name="wind", component_type="Generator")


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(_COUNT)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for name in ("gas", "wind"):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": name,
            "bus": "zone_1",
            "p_nom": 100.0,
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL],
    ids=lambda kind: kind.value,
)
def project(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> Project:
    storage: dict[str, object] = {"warehouse_kind": request.param.value}
    if request.param is WarehouseKind.POSTGRESQL:
        storage["warehouse_settings"] = {"url": request.getfixturevalue("postgresql_url")}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(_build_network(), "create network")
    body = {"generators": {"p_max_pu": {"gas": [0.5] * _COUNT, "wind": [0.25] * _COUNT}}}
    Project.get("acme").write_series(
        "baseline", [json.dumps(body).encode("utf-8")], title="write series"
    )
    return Project.get("acme")


@pytest.fixture()
def saved_changes(monkeypatch: pytest.MonkeyPatch) -> list[ComponentsChange]:
    """Each change a save writes."""
    changes: list[ComponentsChange] = []
    original = Project.update_components

    def update_components(self: Project, name: str, change: ComponentsChange, **kwargs: Any) -> Any:
        changes.append(change)
        return original(self, name, change, **kwargs)

    monkeypatch.setattr(Project, "update_components", update_components)
    return changes


def _read_component(network: Network, component_type: str, name: str) -> ComponentModel:
    held = network.find_component(component_type, name)
    assert held is not None
    return held


def _read_series(project: Project) -> dict[tuple[str, str], tuple[float, ...]]:
    return {
        (component.name, parameter.attribute): tuple(parameter.values.tolist())
        for component in project.get_network("baseline").model.list_components("Generator")
        for parameter in component.parameters
    }


def _held_series(name: str) -> SeriesIdentity:
    return SeriesIdentity("Generator", name, "p_max_pu")


def _save(network: Network) -> VersionInfo:
    return network.save(title="edit")


def test_a_save_does_not_ask_again_whether_the_project_exists(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read that answered this network asked already, and on the git backend each ask
    starts a git process of its own."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.get_component_handle("Generator", "gas").set(p_nom=140.0)
    asked = _count_project_exists_checks(monkeypatch)

    # Act
    _save(network)

    # Assert
    assert asked == []


def _count_project_exists_checks(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    asked: list[str] = []
    projects = get_warehouse().projects
    real = projects.exists

    def exists(name: str) -> bool:
        asked.append(name)
        return real(name)

    monkeypatch.setattr(projects, "exists", exists)
    return asked


def test_each_series_is_a_stand_in_of_its_length_that_holds_no_memory(project: Project) -> None:
    # Act
    network = project.get_network_without_series_values("baseline")

    # Assert
    gas = network.find_component("Generator", "gas")
    assert gas is not None
    parameter = gas.find_parameter("p_max_pu")
    assert parameter is not None
    assert parameter.values.size == _COUNT
    assert parameter.values.strides == (0,)


def test_an_edit_saves_only_its_component_with_the_series_it_keeps(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    assert change.removed_components == frozenset()
    assert [put.kept_series for put in change.put_components] == [frozenset({_held_series("gas")})]
    stored = project.get_network("baseline").find_component("Generator", "gas")
    assert stored is not None
    assert stored.model_dump()["p_nom"] == 120.0
    assert _read_series(project) == {
        ("gas", "p_max_pu"): (0.5,) * _COUNT,
        ("wind", "p_max_pu"): (0.25,) * _COUNT,
    }


def test_an_edit_through_a_component_handle_is_saved(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    """A handle writes straight into the component the network holds. A save that took the
    changed components from a caller's own list, rather than reading them from the network,
    would answer a new version that does not hold this edit."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.get_component_handle("Generator", "gas").set(p_nom=140.0)

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    assert [put.component.name for put in change.put_components] == ["gas"]
    stored = project.get_network("baseline").find_component("Generator", "gas")
    assert stored is not None
    assert stored.model_dump()["p_nom"] == 140.0


def test_a_renamed_component_keeps_its_series_under_its_new_name(project: Project) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"name": "gas2"})

    # Act
    _save(network)

    # Assert
    assert _read_series(project) == {
        ("gas2", "p_max_pu"): (0.5,) * _COUNT,
        ("wind", "p_max_pu"): (0.25,) * _COUNT,
    }


def test_a_deleted_component_takes_its_series(project: Project) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.remove_component("Generator", "wind")

    # Act
    _save(network)

    # Assert
    assert _read_series(project) == {("gas", "p_max_pu"): (0.5,) * _COUNT}


def test_a_component_deleted_and_added_again_holds_no_series(project: Project) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.remove_component("Generator", "gas")
    network.add_component("Generator", "gas", bus="zone_1")

    # Act
    _save(network)

    # Assert
    assert _read_series(project) == {("wind", "p_max_pu"): (0.25,) * _COUNT}


def test_a_second_save_builds_on_the_first(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"name": "gas2"})
    _save(network)
    network.update_component("Generator", "gas2", set={"p_nom": 80.0})

    # Act
    _save(network)

    # Assert
    second = saved_changes[-1]
    assert second.removed_components == frozenset()
    assert [put.kept_series for put in second.put_components] == [frozenset({_held_series("gas2")})]
    assert _read_series(project)[("gas2", "p_max_pu")] == (0.5,) * _COUNT


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("an edit that keeps every series in place must read none")


def test_an_edit_that_keeps_every_series_in_place_reads_none(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act
    with monkeypatch.context() as refusing:
        for owner, name in (
            (StoredSeries, "read"),
            (StoredSeries, "write"),
            (_git, "extract_series"),
            (Network, "parse_model"),
            (PostgresqlNetworkWarehouse, "get_version"),
        ):
            refusing.setattr(owner, name, _refuse)
        set_duckdb_refusal_outside_held_statements(refusing, _refuse)
        _save(network)

    # Assert
    assert _read_series(project)[("gas", "p_max_pu")] == (0.5,) * _COUNT


def test_a_change_the_save_cannot_write_is_refused_and_writes_nothing(project: Project) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    before = project.get_network_record("baseline").version.version_id
    network.derived_values = (DerivedValue(name="output", expression="sum(Generator.p)"),)

    # Act / Assert
    with pytest.raises(SeriesValuesNotReadError, match="derived_values"):
        _save(network)
    assert project.get_network_record("baseline").version.version_id == before


def test_the_constraints_are_saved_with_the_components(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    # Arrange
    cap = CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 500")
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})
    network.constraints = (cap,)

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    assert change.constraints == (cap,)
    assert project.get_network_record("baseline").constraints == (cap,)


def test_an_edit_of_the_components_alone_names_no_constraints(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    assert change.constraints is None


@pytest.mark.parametrize(
    "read",
    [lambda network: network.model_dump(), lambda network: network.build_frame("Generator")],
    ids=["dump", "frame"],
)
def test_a_read_of_series_values_is_refused(
    project: Project, read: Callable[[Network], object]
) -> None:
    network = project.get_network_without_series_values("baseline")

    with pytest.raises(SeriesValuesNotReadError):
        read(network)


def test_a_solved_network_saves_only_the_component_an_edit_changed(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    """The edit drops every output in place, which changes no component's input."""
    # Arrange
    solved = project.get_network("baseline").model
    for component in solved.list_components("Generator"):
        component.set_parameter(
            Parameter(attribute="p_nom_opt", values=(90.0,), value_kind=ValueKind.CONSTANT),
            check_capability=False,
        )
    solved.status = NetworkStatus.SUCCEEDED
    solved.metadata = {"objective": 1.0}
    get_warehouse().networks.update(NetworkKey("acme", "baseline"), solved, "solved")
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    assert [put.component.name for put in change.put_components] == ["gas"]
    assert project.get_network_record("baseline").version.status is NetworkStatus.NOT_RUN


def test_a_change_names_the_version_it_was_read_at(project: Project) -> None:
    """Another save lands between the read and this save, so the latest version is not the
    one read."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    read = network.version
    other = project.get_network_without_series_values("baseline")
    other.update_component("Generator", "wind", set={"p_nom": 60.0})
    _save(other)
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act / Assert
    if not get_warehouse().networks.keeps_history:
        with pytest.raises(VersionConflictError):
            _save(network)
        return
    info = _save(network)
    assert info.parent_version_id == read


def _rename(network: Network, name: str, new_name: str) -> None:
    network.update_component("Generator", name, set={"name": new_name})


def _delete_gas_and_rename_wind_to_it(network: Network) -> None:
    network.remove_component("Generator", "gas")
    _rename(network, "wind", "gas")


def _swap_gas_and_wind(network: Network) -> None:
    _rename(network, "gas", "spare")
    _rename(network, "wind", "gas")
    _rename(network, "spare", "wind")


@pytest.mark.parametrize(
    ("edit", "expected"),
    [
        (_delete_gas_and_rename_wind_to_it, {("gas", "p_max_pu"): (0.25,) * _COUNT}),
        (
            _swap_gas_and_wind,
            {("gas", "p_max_pu"): (0.25,) * _COUNT, ("wind", "p_max_pu"): (0.5,) * _COUNT},
        ),
    ],
    ids=["delete-and-rename", "swap"],
)
def test_a_component_that_takes_another_ones_name_takes_its_series(
    project: Project,
    edit: Callable[[Network], None],
    expected: dict[tuple[str, str], tuple[float, ...]],
) -> None:
    """Both generators hold the same values but their series, so only the stand-ins tell
    them apart."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    edit(network)

    # Act
    _save(network)

    # Assert
    assert _read_series(project) == expected


def test_a_save_that_changes_nothing_writes_nothing(project: Project) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    before = project.get_network_record("baseline").version.version_id

    # Act
    info = _save(network)

    # Assert
    assert info.version_id == before
    assert project.get_network_record("baseline").version.version_id == before


def test_a_whole_save_of_it_is_refused_and_writes_nothing(project: Project) -> None:
    """A whole save would write each stand-in over its stored series."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act / Assert
    with pytest.raises(SeriesValuesNotReadError):
        project.save_network(network, title="edit")
    assert _read_series(project)[("gas", "p_max_pu")] == (0.5,) * _COUNT


def test_a_put_component_holds_no_stand_in(
    project: Project, saved_changes: list[ComponentsChange]
) -> None:
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    # Act
    _save(network)

    # Assert
    (change,) = saved_changes
    (put,) = change.put_components
    assert isinstance(put, PutComponent)
    assert put.component.find_parameter("p_max_pu") is None


class TestAnEditOfSomeComponents:
    """A write that reads only the components it changes. The refusal a whole-network write
    makes must hold here too, because the version's other components are unchanged by it."""

    def test_it_saves_a_change_holding_only_what_it_read(
        self, project: Project, saved_changes: list[ComponentsChange]
    ) -> None:
        # Arrange
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])

        # Act
        network.get_component_handle("Generator", "gas").set(p_nom=140.0)
        _save(network)

        # Assert
        (change,) = saved_changes
        assert [put.component.name for put in change.put_components] == ["gas"]
        assert change.removed_components == frozenset()

    def test_it_reads_no_other_component(self, project: Project) -> None:
        # Act
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])

        # Assert
        assert [component.name for component in network.components] == ["gas"]

    def test_it_keeps_the_series_of_what_it_read(
        self, project: Project, saved_changes: list[ComponentsChange]
    ) -> None:
        """A component the write puts keeps the stored series it names, which the stand-ins
        carry. Without them the save would drop the series it did not read."""
        # Arrange
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])

        # Act
        network.get_component_handle("Generator", "gas").set(p_nom=140.0)
        _save(network)

        # Assert
        (change,) = saved_changes
        (put,) = change.put_components
        assert {held.attribute for held in put.kept_series} == {"p_max_pu"}

    def test_a_write_is_refused_while_another_component_names_nothing(
        self, project: Project
    ) -> None:
        """The rule the owner kept: a write to one component is refused while another holds a
        required reference that names nothing. The other component is not read here, so the
        refusal comes from storage."""
        # Arrange
        _write_a_dangling_reference(project)
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])
        network.get_component_handle("Generator", "gas").set(p_nom=140.0)

        # Act / Assert
        with pytest.raises(InvalidNetworkValuesError) as refused:
            _save(network)
        assert [problem.location for problem in refused.value.problems] == ["Generator.wind.bus"]

    def test_a_write_that_fixes_the_dangling_reference_is_saved(self, project: Project) -> None:
        """What the version stores about a component the write changes is stale, so the write
        must not be refused by the state it is fixing."""
        # Arrange
        _write_a_dangling_reference(project)
        network = project.get_components_to_edit("baseline", "Generator", ["wind"])

        # Act
        network.get_component_handle("Generator", "wind").set(bus="zone_1")
        info = _save(network)

        # Assert
        assert info.version_id
        whole = project.get_network_without_series_values("baseline")
        wind = whole.find_component("Generator", "wind")
        assert wind is not None
        assert wind.find_metadata_value("bus") == "zone_1"

    def test_a_write_whose_own_reference_names_nothing_is_refused(self, project: Project) -> None:
        """The written component's references are resolved against the components the version
        holds, which this network does not hold."""
        # Arrange
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])
        network.get_component_handle("Generator", "gas").set(bus="nowhere")

        # Act / Assert
        with pytest.raises(InvalidNetworkValuesError) as refused:
            _save(network)
        assert [problem.location for problem in refused.value.problems] == ["Generator.gas.bus"]

    def test_a_write_naming_a_component_the_version_holds_is_saved(self, project: Project) -> None:
        # Arrange
        whole = project.get_network_without_series_values("baseline")
        whole.add_component("Bus", "zone_2")
        whole.save(title="a second bus")
        network = project.get_components_to_edit("baseline", "Generator", ["gas"])

        # Act
        network.get_component_handle("Generator", "gas").set(bus="zone_2")
        info = _save(network)

        # Assert
        assert info.version_id


def _write_a_dangling_reference(project: Project, *, component_type: str = "Generator") -> None:
    """A version holding a required reference that names nothing, which a write of its own
    components cannot make: the warehouse takes the change without the model's check."""
    network = project.get_network_without_series_values("baseline")
    wind = network.find_component("Generator", "wind")
    assert wind is not None
    moved = wind.model_copy(update={"component_type": component_type})
    moved.bus = "nowhere"
    held = [parameter.attribute for parameter in moved.parameters]
    for attribute in held:
        moved.remove_parameter(attribute)
    project.update_components(
        "baseline",
        ComponentsChange(
            put_components=(
                PutComponent(
                    moved,
                    frozenset(SeriesIdentity("Generator", "wind", attribute) for attribute in held),
                ),
            )
        ),
        title="dangle a reference",
        parent_version_id=VersionId(network.version or ""),
    )


def test_a_network_holding_some_components_refuses_to_remove_one(project: Project) -> None:
    """It cannot say which of the components it did not read required the one it removes, so
    it refuses rather than leave a required reference naming nothing."""
    # Arrange
    network = project.get_components_to_edit("baseline", "Generator", ["gas"])

    # Act
    network.remove_component("Generator", "gas")

    # Assert
    with pytest.raises(ComponentsNotReadError):
        _save(network)


def test_a_target_type_written_in_another_case_still_resolves(project: Project) -> None:
    """A Shape's ``idx`` names a component of the type its ``component`` field holds, which
    is whatever text a caller wrote. Storage answers the type as the component stores it, so
    a match on the raw spelling would report a reference that resolves."""
    # Arrange
    whole = project.get_network_without_series_values("baseline")
    whole.add_component("Shape", "zone_shape", component="bus", idx="zone_1")
    whole.save(title="a shape naming a bus in lower case")
    network = project.get_components_to_edit("baseline", "Shape", ["zone_shape"])

    # Act
    unresolved = network.list_unresolved_references()

    # Assert
    assert [each.location for each in unresolved] == []


def test_a_warning_read_after_a_save_asks_storage_nothing(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The route reads the warnings after the save. A second storage read there would read
    the version just written, which an unversioned backend may already have replaced."""
    # Arrange
    network = project.get_components_to_edit("baseline", "Generator", ["gas"])
    network.get_component_handle("Generator", "gas").set(p_nom=140.0)
    _save(network)
    held = Project.list_held_component_keys
    asked: list[str] = []

    def count_the_read(self: Project, name: str, keys: Any, **kwargs: Any) -> Any:
        asked.append(name)
        return held(self, name, keys, **kwargs)

    monkeypatch.setattr(Project, "list_held_component_keys", count_the_read)

    # Act
    network.list_unresolved_references()

    # Assert
    assert asked == []


def test_a_network_holding_some_components_refuses_to_add_one(project: Project) -> None:
    """A component it adds may be one the version already holds, which a put replaces along
    with the series that component keeps. It cannot see that, so it refuses."""
    # Arrange
    network = project.get_components_to_edit("baseline", "Generator", ["gas"])

    # Act
    network.add_component("Generator", "wind", bus="zone_1", p_nom=10.0)

    # Assert
    with pytest.raises(ComponentsNotReadError):
        _save(network)


def test_a_write_whose_version_another_write_replaced_is_a_conflict(project: Project) -> None:
    """A backend that keeps one version answers nothing for the version this network read,
    once another write lands. A caller retries a conflict and gives up on a read that
    answers nothing, so the save reports the conflict.

    A backend that keeps its history still holds that version, so the save branches off it,
    as a whole-network save of the same shape does.
    """
    # Arrange
    network = project.get_components_to_edit("baseline", "Generator", ["gas"])
    network.get_component_handle("Generator", "gas").set(p_nom=140.0)
    whole = project.get_network_without_series_values("baseline")
    whole.get_component_handle("Generator", "wind").set(p_nom=55.0)
    whole.save(title="another write lands first")

    # Act / Assert
    if get_warehouse().networks.keeps_history:
        assert _save(network).version_id
        return
    with pytest.raises(VersionConflictError):
        _save(network)


def test_a_target_type_of_only_spaces_is_unresolved_and_asks_storage_nothing(
    project: Project,
) -> None:
    """A Shape's ``component`` field holds whatever text a caller wrote, and PyPSA accepts
    spaces. No component holds a blank type, so the reference stays unresolved; a read of a
    selection of that type would refuse the name."""
    # Arrange
    whole = project.get_network_without_series_values("baseline")
    whole.add_component("Shape", "blank_shape", component=" ", idx="zone_1")
    whole.save(title="a shape naming a blank type")
    network = project.get_components_to_edit("baseline", "Shape", ["blank_shape"])

    # Act
    unresolved = network.list_unresolved_references()

    # Assert
    assert [each.location for each in unresolved] == ["Shape.blank_shape.idx"]


def _count_the_reads(monkeypatch: pytest.MonkeyPatch) -> dict[str, int]:
    """How many reads of each kind a command made: the components it names, or every one."""
    counts = {"selected": 0, "whole": 0}
    selected = Project.get_components_to_edit
    whole = Project.get_network_without_series_values

    def count_the_selected_read(self: Project, *arguments: Any, **named: Any) -> Any:
        counts["selected"] += 1
        return selected(self, *arguments, **named)

    def count_the_whole_read(self: Project, *arguments: Any, **named: Any) -> Any:
        counts["whole"] += 1
        return whole(self, *arguments, **named)

    monkeypatch.setattr(Project, "get_components_to_edit", count_the_selected_read)
    monkeypatch.setattr(Project, "get_network_without_series_values", count_the_whole_read)
    return counts


def _update_the_gas_generator() -> list[ComponentEdit]:
    return [
        ComponentEdit(
            kind=ComponentEditKind.UPDATE,
            component_type="Generator",
            name="gas",
            attributes={"p_nom": 120.0},
        )
    ]


def test_a_batch_of_updates_reads_the_components_it_names(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    counts = _count_the_reads(monkeypatch)

    # Act
    project.update_components_from_edits("baseline", _update_the_gas_generator())

    # Assert
    assert counts == {"selected": 1, "whole": 0}


def test_a_version_holding_a_derived_value_is_read_whole(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A derived value's expression steps to whatever components it names, as a constraint's
    does."""
    # Arrange
    stored = _build_network()
    stored.derived_values = (DerivedValue(name="fleet", expression="sum(Generator.p_nom)"),)
    get_warehouse().networks.update(
        NetworkKey(project="acme", name="baseline"), stored, "add a derived value"
    )
    counts = _count_the_reads(monkeypatch)

    # Act
    project.update_components_from_edits("baseline", _update_the_gas_generator())

    # Assert
    assert counts == {"selected": 0, "whole": 1}


def test_a_framework_whose_own_rules_read_every_component_is_read_whole(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Calliope's rules read the whole model, so a caller holding part of one cannot answer
    them."""
    # Arrange
    framework = get_framework_or_fallback(tz_ps_pypsa.FRAMEWORK_NAME)
    monkeypatch.setattr(
        type(framework), "has_whole_network_rules", property(lambda self: True), raising=True
    )
    counts = _count_the_reads(monkeypatch)

    # Act
    project.update_components_from_edits("baseline", _update_the_gas_generator())

    # Assert
    assert counts == {"selected": 0, "whole": 1}


def test_an_edit_naming_a_type_no_framework_declares_is_read_whole(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The whole-network path refuses the edit, rather than a read of the named components
    answering a refusal of its own."""
    # Arrange
    counts = _count_the_reads(monkeypatch)
    edits = [
        ComponentEdit(
            kind=ComponentEditKind.UPDATE,
            component_type="widgets",
            name="gas",
            attributes={"p_nom": 120.0},
        )
    ]

    # Act / Assert
    with pytest.raises(ComponentEditRefusedError, match="no component type 'widgets'"):
        project.update_components_from_edits("baseline", edits)
    assert counts == {"selected": 0, "whole": 1}


def test_an_update_naming_a_name_among_its_attributes_is_refused(project: Project) -> None:
    """``new_name`` is the one way an edit renames. A name among the attributes would rename
    the component under the run, which then holds a component it never read."""
    # Arrange
    before = project.get_network_record("baseline").version.version_id
    edits = [
        ComponentEdit(
            kind=ComponentEditKind.UPDATE,
            component_type="Generator",
            name="gas",
            attributes={"name": "gas2"},
        )
    ]

    # Act / Assert
    with pytest.raises(ComponentEditRefusedError, match="name"):
        project.update_components_from_edits("baseline", edits)
    assert project.get_network_record("baseline").version.version_id == before


def test_an_update_and_its_undo_write_nothing_when_the_component_holds_a_curve(
    project: Project,
) -> None:
    """A component built again from its body holds its curve in new arrays, and a mark that
    read their identity would read the rebuilt component as changed."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"capital_cost": {0.0: 1.0, 10.0: 20.0}})
    _save(network)
    before = project.get_network_record("baseline").version.version_id

    # Act
    outcome = project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Generator",
                name="gas",
                attributes={"p_nom": 120.0},
            ),
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Generator",
                name="gas",
                attributes={"p_nom": 100.0},
            ),
        ],
    )

    # Assert
    assert outcome.version_id == before
    assert project.get_network_record("baseline").version.version_id == before


def test_a_swap_of_two_names_writes_the_references_it_moved(project: Project) -> None:
    """Every name the batch touches ends holding the mark it was read with, and the generator
    that named one of them moved. A check of the touched names alone answers no change and
    the move reaches no version."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.add_component("Bus", "zone_2")
    _save(network)
    before = project.get_network_record("baseline").version.version_id

    # Act
    project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Bus",
                name="zone_1",
                new_name="zone_held",
            ),
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Bus",
                name="zone_2",
                new_name="zone_1",
            ),
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Bus",
                name="zone_held",
                new_name="zone_2",
            ),
        ],
    )

    # Assert
    assert project.get_network_record("baseline").version.version_id != before
    stored = project.get_network_without_series_values("baseline")
    assert _read_component(stored, "Generator", "gas").model_dump()["bus"] == "zone_2"


def test_a_python_caller_sets_a_number_the_framework_leaves_unbounded(project: Project) -> None:
    """PyPSA's own default for ``p_nom_max`` is infinity. Only a transport that reads JSON
    asks a caller to send it as a string, because JSON carries no infinity."""
    # Arrange: a finite bound first, so infinity is a change the save must write.
    project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Generator",
                name="gas",
                attributes={"p_nom_max": 200.0},
            )
        ],
    )
    bounded = project.get_network_record("baseline").version.version_id

    # Act
    outcome = project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Generator",
                name="gas",
                attributes={"p_nom_max": math.inf},
            )
        ],
    )

    # Assert
    assert outcome.version_id != bounded
    stored = project.get_network_without_series_values("baseline")
    assert _read_component(stored, "Generator", "gas").model_dump()["p_nom_max"] == math.inf


def test_a_create_naming_its_own_name_among_its_attributes_is_refused(project: Project) -> None:
    """A create's name is the edit's, and nothing drops a name from a create's attributes
    before ``Network.add_component`` refuses it with a bare ``TypeError``."""
    # Arrange
    edits = [
        ComponentEdit(
            kind=ComponentEditKind.CREATE,
            component_type="Bus",
            name="zone_2",
            attributes={"name": "zone_2"},
        )
    ]

    # Act / Assert
    with pytest.raises(ComponentEditRefusedError, match="name"):
        project.update_components_from_edits("baseline", edits)


def test_a_network_whose_project_was_deleted_answers_no_results(project: Project) -> None:
    """A caller reads whether a network has results through its project, and a project
    another caller deleted is not there to answer."""
    # Arrange
    network = project.get_network_without_series_values("baseline")

    # Act
    project.delete(cascade=True)

    # Assert
    with pytest.raises(ProjectNotFoundError):
        network.has_results()


@pytest.mark.parametrize("reads_every_component", [True, False], ids=["whole", "selected"])
def test_a_save_after_the_project_was_deleted_names_the_project(
    project: Project, reads_every_component: bool
) -> None:
    """The write and the checks before it go through the project the read already proved, so
    none of them asks a second time whether that project is there. What a caller lost is the
    project, and a network read with a selection reaches storage twice more: once for the
    references of the version and once for the components it does not hold."""
    # Arrange
    network = (
        project.get_network_without_series_values("baseline")
        if reads_every_component
        else project.get_components_to_edit("baseline", "Generator", ["gas"])
    )
    network.update_component("Generator", "gas", set={"p_nom": 120.0})
    project.delete(cascade=True)

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        _save(network)


def test_a_short_save_asks_no_second_time_whether_the_project_exists(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The reads the check makes belong to the write, which the read already proved the
    project for. The whole-network path reaches none of them, so only this path counts."""
    # Arrange
    asked = _count_project_exists_checks(monkeypatch)
    counts = _count_the_reads(monkeypatch)

    # Act
    project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="Generator",
                name="gas",
                attributes={"p_nom": 120.0},
            )
        ],
    )

    # Assert
    assert counts == {"selected": 1, "whole": 0}, "the batch did not take the short read"
    assert asked == []


def test_a_version_replaced_and_a_project_deleted_names_the_project(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The conflict path reads the record to name the version that replaced this one, and
    that read goes through the project this network holds too. Each backend answers that the
    network is gone before it answers that the version is, so the replacement is staged
    here."""
    # Arrange
    network = project.get_components_to_edit("baseline", "Generator", ["gas"])
    network.update_component("Generator", "gas", set={"p_nom": 120.0})

    def refuse_the_version(self: Project, *arguments: Any, **named: Any) -> Any:
        raise VersionNotFoundError(
            NetworkKey(project=project.name, name="baseline"), VersionId("gone")
        )

    monkeypatch.setattr(Project, "list_unresolved_references", refuse_the_version)
    project.delete(cascade=True)

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        _save(network)


def test_a_save_does_not_follow_a_rename_of_the_project_it_was_read_through(
    project: Project,
) -> None:
    """A caller holds the project a network was read through, and a rename through that
    project moves that caller's project. The write names the project this network holds, so
    it does not follow the rename."""
    # Arrange
    network = project.get_network_without_series_values("baseline")
    network.update_component("Generator", "gas", set={"p_nom": 120.0})
    project.rename("acme-renamed")

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        _save(network)


def _count_the_listings(monkeypatch: pytest.MonkeyPatch) -> dict[str, int]:
    """How many times a run lists the components of each type."""
    counts: dict[str, int] = {}
    listed = Network.list_components

    def list_components(self: Network, component_type: Any) -> Any:
        name = component_type if isinstance(component_type, str) else str(component_type)
        counts[name] = counts.get(name, 0) + 1
        return listed(self, component_type)

    monkeypatch.setattr(Network, "list_components", list_components)
    return counts


def test_a_run_of_updates_lists_a_type_once(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A listing for each edit costs the square of the batch size."""
    # Arrange
    counts = _count_the_listings(monkeypatch)

    # Act
    project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="generators",
                name=name,
                attributes={"p_nom": 120.0},
            )
            for name in ("gas", "wind")
        ],
    )

    # Assert
    assert counts.get("Generator") == 1


def test_an_update_after_a_create_in_the_same_run_finds_the_new_component(
    project: Project,
) -> None:
    """The create changes which components the network holds, so the listing the first
    update took does not name the new one."""
    # Act
    project.update_components_from_edits(
        "baseline",
        [
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="generators",
                name="gas",
                attributes={"p_nom": 110.0},
            ),
            ComponentEdit(
                kind=ComponentEditKind.CREATE,
                component_type="generators",
                name="solar",
                attributes={"bus": "zone_1", "p_nom": 10.0},
            ),
            ComponentEdit(
                kind=ComponentEditKind.UPDATE,
                component_type="generators",
                name="solar",
                attributes={"p_nom": 20.0},
            ),
        ],
    )

    # Assert
    stored = project.get_network_without_series_values("baseline")
    assert _read_component(stored, "Generator", "solar").model_dump()["p_nom"] == 20.0
