"""The state an outcome step that failed every attempt leaves: the store records the
cancel, and the network the import saved is still there."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import discard_networks_of_cancelled_imports
from tz_ps_models import ImportOutcome, ImportRequest, VersionId

from tests.support.durable_import_child import FIXTURE, NETWORK, PROJECT, build_network_imports
from tz_ps_conductor import NetworkImports, Project


@pytest.fixture
def imports(tmp_path: Path) -> NetworkImports:
    built = build_network_imports(StorageConfig(root_path=str(tmp_path)))
    built.projects.create(PROJECT)
    return built


def _save_then_cancel(imports: NetworkImports) -> str:
    import_id = _save_while_running(imports)
    imports.store.mark_cancelled(import_id)
    return import_id


def _save_while_running(imports: NetworkImports) -> str:
    import_id = _start(imports)
    _import(imports.projects.get(PROJECT), import_id)
    return import_id


def _start(imports: NetworkImports) -> str:
    request = ImportRequest(
        project=PROJECT,
        name=NETWORK,
        framework="pypsa",
        format="pypsa-netcdf",
        file_name=FIXTURE.name,
        staged_file="0123.nc",
    )
    import_id = imports.store.submit(request).import_id
    imports.store.mark_running(import_id)
    return import_id


def _import(project: Project, import_id: str) -> None:
    project.import_network(
        NETWORK,
        FIXTURE,
        file_format="pypsa-netcdf",
        title=f"Import {import_id}",
        import_id=import_id,
    )


def test_the_sweep_deletes_a_cancelled_import_s_network_and_frees_the_name(
    imports: NetworkImports,
) -> None:
    # Arrange
    import_id = _save_then_cancel(imports)

    # Act
    discarded = discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    project = imports.projects.get(PROJECT)
    assert discarded == [import_id]
    assert not project.has_network(NETWORK)
    _import(project, "a-new-import")
    assert project.has_network(NETWORK)


def test_the_sweep_keeps_a_cancelled_import_s_network_that_gained_another_write_s_version(
    imports: NetworkImports,
) -> None:
    # Arrange
    _save_then_cancel(imports)
    project = imports.projects.get(PROJECT)
    held = project.get_network(NETWORK)
    held.description = "Edited by hand"
    held.save(title="Edited by hand")

    # Act
    discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    assert project.has_network(NETWORK)
    assert project.get_network(NETWORK).description == "Edited by hand"


def test_the_sweep_keeps_a_network_added_again_under_a_cancelled_import_s_name(
    imports: NetworkImports,
) -> None:
    # Arrange
    _save_then_cancel(imports)
    project = imports.projects.get(PROJECT)
    project.delete_network(NETWORK)
    _import(project, "another-import")

    # Act
    discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    versions = project.list_versions(NETWORK)
    assert [version.authoring_import_id for version in versions] == ["another-import"]


def test_a_running_import_s_network_is_not_discarded(imports: NetworkImports) -> None:
    # Arrange
    import_id = _save_while_running(imports)

    # Act
    imports.discard_cancelled_network(import_id)

    # Assert
    assert imports.projects.get(PROJECT).has_network(NETWORK)


def test_a_second_start_up_does_not_read_an_import_whose_network_the_first_deleted(
    imports: NetworkImports,
) -> None:
    # Arrange
    import_id = _save_then_cancel(imports)
    assert discard_networks_of_cancelled_imports(imports.store, imports) == [import_id]

    # Act
    discarded = discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    assert discarded == []


def test_a_second_start_up_does_not_read_an_import_whose_network_the_first_kept(
    imports: NetworkImports,
) -> None:
    # Arrange
    import_id = _save_then_cancel(imports)
    held = imports.projects.get(PROJECT).get_network(NETWORK)
    held.description = "Edited by hand"
    held.save(title="Edited by hand")
    assert discard_networks_of_cancelled_imports(imports.store, imports) == [import_id]

    # Act
    discarded = discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    assert discarded == []


def test_a_second_start_up_does_not_read_an_import_cancelled_before_its_save(
    imports: NetworkImports,
) -> None:
    # Arrange
    import_id = _start(imports)
    imports.store.mark_cancelled(import_id)
    assert discard_networks_of_cancelled_imports(imports.store, imports) == [import_id]

    # Act
    discarded = discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    assert discarded == []


def test_the_sweep_does_not_read_an_import_whose_outcome_step_deleted_its_network(
    imports: NetworkImports,
) -> None:
    # Arrange
    import_id = _save_then_cancel(imports)
    imports.record_outcome(import_id, ImportOutcome.build_success(VersionId("v1")))
    assert not imports.projects.get(PROJECT).has_network(NETWORK)

    # Act
    discarded = discard_networks_of_cancelled_imports(imports.store, imports)

    # Assert
    assert discarded == []
