from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    INDEX_FILE_NAME,
    NetworkIndex,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.scheduled_jobs import (
    COLLECT_GARBAGE_JOB,
    PACK_REFS_JOB,
    REPAIR_INDEX_JOB,
    GitScheduledJobs,
)
from tz_ps_datawarehouse.config import STATE_DIRECTORY
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel
from tz_ps_ports import ScheduledJob, UnknownScheduledJobError
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey("acme", "baseline")


def build_networks_with_one_network(root: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(root)
    GitJsonProjectWarehouse(root, networks).create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="bus0", component_type="Bus"))
    networks.add(network, "create network")
    return networks


def build_current_ref() -> str:
    return GitJsonNetworkWarehouse.build_network_current_ref(
        encode_project_segment(KEY.project), encode_segment(KEY.name)
    )


def test_git_lists_its_jobs_with_their_crons(tmp_path: Path) -> None:
    # Arrange
    jobs = GitScheduledJobs(GitJsonNetworkWarehouse(tmp_path))

    # Act
    listed = jobs.list_scheduled_jobs()

    # Assert
    assert listed == [
        ScheduledJob("pack-warehouse-refs", "0 0 * * * *"),
        ScheduledJob("repair-network-index", "0 */5 * * * *"),
        ScheduledJob("collect-warehouse-garbage", "0 30 * * * *"),
    ]


def test_the_pack_job_packs_a_loose_ref(tmp_path: Path) -> None:
    # Arrange
    networks = build_networks_with_one_network(tmp_path)
    loose_ref = tmp_path / ".git" / build_current_ref()
    assert loose_ref.exists()

    # Act
    is_more_to_run = GitScheduledJobs(networks).run_scheduled_job(PACK_REFS_JOB)

    # Assert
    assert is_more_to_run is False
    assert not loose_ref.exists()
    assert build_current_ref() in (tmp_path / ".git" / "packed-refs").read_text()


def test_the_garbage_job_collects_when_due(tmp_path: Path) -> None:
    # Arrange
    networks = build_networks_with_one_network(tmp_path)
    marker = tmp_path / STATE_DIRECTORY / _git.GARBAGE_COLLECTION_MARKER

    # Act
    is_more_to_run = GitScheduledJobs(networks).run_scheduled_job(COLLECT_GARBAGE_JOB)

    # Assert
    assert is_more_to_run is False
    assert marker.exists()


def test_the_repair_job_repairs_a_stale_row(tmp_path: Path) -> None:
    # Arrange
    networks = build_networks_with_one_network(tmp_path)
    index = NetworkIndex(tmp_path / STATE_DIRECTORY / INDEX_FILE_NAME)
    assert len(index.read_version_shas()) == 1
    _git.delete_refs(tmp_path, [build_current_ref()])

    # Act
    is_more_to_run = GitScheduledJobs(networks).run_scheduled_job(REPAIR_INDEX_JOB)

    # Assert
    assert is_more_to_run is False
    assert len(index.read_version_shas()) == 0


def test_an_unknown_job_name_is_refused(tmp_path: Path) -> None:
    jobs = GitScheduledJobs(GitJsonNetworkWarehouse(tmp_path))

    with pytest.raises(UnknownScheduledJobError):
        jobs.run_scheduled_job("nothing")


def test_the_git_persistence_carries_its_jobs(tmp_path: Path) -> None:
    storage = StorageConfig(warehouse_kind=WarehouseKind.GIT, root_path=str(tmp_path))

    persistence = build_persistence(build_warehouse_dependencies(storage))

    assert isinstance(persistence.scheduled_jobs, GitScheduledJobs)
    persistence.stop()


def test_a_non_versioned_persistence_carries_no_jobs(tmp_path: Path) -> None:
    storage = StorageConfig(warehouse_kind=WarehouseKind.NON_VERSIONED, root_path=str(tmp_path))

    persistence = build_persistence(build_warehouse_dependencies(storage))

    assert persistence.scheduled_jobs is None
    persistence.stop()
