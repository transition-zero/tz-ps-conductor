from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from pydantic import ValidationError
from tz_ps_datawarehouse import StorageConfig, build_warehouse
from tz_ps_testing.warehouses import build_warehouse_dependencies

from tests.support.job_submitters import RecordingJobSubmitter
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_config, get_import_staging_space, get_import_store
from tz_ps_conductor.import_staging import ImportStagingSpace
from tz_ps_conductor.network_imports import NetworkImports


def test_a_request_refused_after_its_file_is_staged_leaves_no_file_staged(
    tmp_path: Path,
) -> None:
    # Arrange
    owner = SimpleNamespace(name="acme", has_network=lambda _: False)
    staging = ImportStagingSpace(tmp_path / "imports")
    imports = NetworkImports(
        projects=SimpleNamespace(get=lambda _: owner),  # type: ignore[arg-type]
        store=SimpleNamespace(),
        staging=staging,
        executor=SimpleNamespace(),
        jobs=RecordingJobSubmitter(),
    )

    # Act
    with pytest.raises(ValidationError):
        imports.submit(
            "acme",
            "iberia",
            [b"netcdf"],
            file_format="pypsa-netcdf",
            file_name="iberia.nc",
            max_bytes=1024,
            title="2030\x00",
        )

    # Assert
    assert list(staging.directory.iterdir()) == []


def test_an_import_saves_into_the_unassigned_project_an_opening_deleted_after_its_submit() -> None:
    # Arrange
    imports = NetworkImports(
        projects=Project.build_default_factory(),
        store=get_import_store(),
        staging=get_import_staging_space(),
        executor=SimpleNamespace(submit_import=lambda _: None),
        jobs=RecordingJobSubmitter(),
    )
    submitted = imports.submit(
        "",
        "iberia",
        [(Path(__file__).parent / "fixtures" / "example_3.nc").read_bytes()],
        file_format="pypsa-netcdf",
        file_name="example_3.nc",
        max_bytes=10**9,
    )
    build_warehouse(build_warehouse_dependencies(get_config(StorageConfig))).stop()

    # Act
    outcome = imports.read_staged_file(submitted.import_id) or imports.save_read_network(
        submitted.import_id
    )

    # Assert
    assert outcome.failure_reason is None
    assert [record.key.name for record in Project.get("").list_network_records()] == ["iberia"]
