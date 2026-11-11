from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from pydantic import ValidationError

from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.network_imports import NetworkImports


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
