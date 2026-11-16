from __future__ import annotations

import importlib.metadata
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_models import ImportRequest
from tz_ps_ports import NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP, LoadFailureReason, NetworkLoadError

from tests.steps.network_file_uploads import read_upload
from tz_ps_composer import Project
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_import_staging_space
from tz_ps_composer.network_imports import NetworkImports

_STAND_IN_DETAIL = "read by the stand-in format"


def _build_stand_in_format(slug: str) -> type:
    class StandIn:
        format = slug
        framework = "PyPSA"
        title = "Stand-in PyPSA NetCDF"
        file_extension = ".nc"
        is_self_contained = True

        def read(self, path: Path) -> Any:
            raise NetworkLoadError(LoadFailureReason.UNREADABLE_CONTENT, _STAND_IN_DETAIL)

    return StandIn


def _advertise_stand_in_format(monkeypatch: pytest.MonkeyPatch, slug: str) -> None:
    advertised = SimpleNamespace(
        name=slug, value="stand_in:StandIn", load=lambda: _build_stand_in_format(slug)
    )
    real = importlib.metadata.entry_points

    def with_the_stand_in(*, group: str) -> Any:
        if group == NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP:
            return [*real(group=group), advertised]
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", with_the_stand_in)


def _build_imports(monkeypatch: pytest.MonkeyPatch, root: Path, file_format: str) -> NetworkImports:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()
    Project.create("acme")
    staging = get_import_staging_space()
    request = ImportRequest(
        project="acme",
        name="iberia",
        framework="PyPSA",
        format=file_format,
        file_name="example_3.nc",
        staged_file=staging.write_staged_file(
            [read_upload("example_3.nc")], max_bytes=10**9, file_extension=".nc"
        ),
    )
    return NetworkImports(
        projects=Project.build_default_factory(),
        store=SimpleNamespace(get=lambda _: SimpleNamespace(request=request)),
        staging=staging,
        executor=SimpleNamespace(),
    )


# One slug sorts before pypsa-netcdf and one after it, so neither the first nor the last
# reader of the framework and file extension is the one that the request names by chance.
@pytest.mark.parametrize("slug", ["pypsa-alpha", "pypsa-zulu"])
def test_an_import_reads_its_file_with_the_reader_of_the_format_it_names(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, slug: str
) -> None:
    # Arrange
    _advertise_stand_in_format(monkeypatch, slug)
    imports = _build_imports(monkeypatch, tmp_path, slug)

    # Act
    outcome = imports.import_staged_file("import-1")

    # Assert
    assert outcome.detail == _STAND_IN_DETAIL


@pytest.mark.parametrize("slug", ["pypsa-alpha", "pypsa-zulu"])
def test_an_import_of_pypsa_netcdf_is_not_read_by_another_format_of_its_framework(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, slug: str
) -> None:
    # Arrange
    _advertise_stand_in_format(monkeypatch, slug)
    imports = _build_imports(monkeypatch, tmp_path, "pypsa-netcdf")

    # Act
    outcome = imports.import_staged_file("import-1")

    # Assert
    assert outcome.failure_reason is None, outcome.detail
