from __future__ import annotations

import hashlib
import os
import sys
import tomllib
from pathlib import Path

import pytest
from tz_ps_ports import ProvisioningError
from tz_ps_solver_sienna.provisioning import SubprocessRunner


def _write_manifest(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        'julia_version = "1.13.2"\n'
        'manifest_format = "2.0"\n\n'
        "[[deps.HiGHS]]\n"
        'git-tree-sha1 = "096cba93cdc8dd80451b7fa1cabfe3f34572f998"\n'
        'uuid = "87dc4568-4c63-4d18-b0c0-bb2238e4078b"\n'
        'version = "1.26.0"\n\n'
        "[[deps.PowerSystems]]\n"
        'git-tree-sha1 = "da253f1d92a0f6887fc37b412e5ea64da28a922e"\n'
        'uuid = "bcd98974-b02a-5e2f-9ee0-a103f5c450dd"\n'
        'version = "5.10.0"\n\n'
        "[[deps.Dates]]\n"
        'uuid = "ade2ca70-3891-5945-98fb-dc099432e06a"\n'
        'version = "1.11.0"\n',
        encoding="utf-8",
    )
    return path


def _instantiate(depot: Path, manifest: Path, *, leave_out: str | None = None) -> None:
    from tz_ps_solver_sienna.runtime import encode_version_slug

    with manifest.open("rb") as file:
        deps = tomllib.load(file)["deps"]
    for name, (entry,) in deps.items():
        if "git-tree-sha1" in entry and name != leave_out:
            slug = encode_version_slug(entry["uuid"], entry["git-tree-sha1"])
            (depot / "packages" / name / slug).mkdir(parents=True)


def _executable(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def _provision(home: Path, project: Path, *, version: str = "1.13.2") -> None:
    from tz_ps_solver_sienna.runtime import RuntimeLayout

    layout = RuntimeLayout(home)
    _executable(layout.build_julia_path(version))
    _instantiate(layout.depot, project / "Manifest.toml")
    layout.sysimage.parent.mkdir(parents=True, exist_ok=True)
    layout.sysimage.write_bytes(b"sysimage")
    digest = hashlib.sha256((project / "Manifest.toml").read_bytes()).hexdigest()
    layout.sysimage_stamp.write_text(digest, encoding="utf-8")


@pytest.mark.parametrize(
    ("uuid", "tree_hash", "slug"),
    [
        (
            "bcd98974-b02a-5e2f-9ee0-a103f5c450dd",
            "da253f1d92a0f6887fc37b412e5ea64da28a922e",
            "a1Tvm",
        ),
        (
            "87dc4568-4c63-4d18-b0c0-bb2238e4078b",
            "096cba93cdc8dd80451b7fa1cabfe3f34572f998",
            "FDUra",
        ),
        (
            "682c06a0-de6a-54ab-a142-c8b1cf79cde6",
            "9939eb6f799a963b3392ac4a1d49d3fc0646eb80",
            "ydhdG",
        ),
    ],
)
def test_a_package_directory_is_named_as_julia_names_it(
    uuid: str, tree_hash: str, slug: str
) -> None:
    # The slugs are the directories Pkg made for these packages in a provisioned depot.
    from tz_ps_solver_sienna.runtime import encode_version_slug

    assert encode_version_slug(uuid, tree_hash) == slug


def test_a_provisioned_home_is_the_runtime(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    home = tmp_path / "home"
    _provision(home, project)
    layout = RuntimeLayout(home)

    # Act
    runtime = find_runtime(layout, project, "1.13.2", path="")

    # Assert
    assert runtime is not None
    assert (runtime.julia, runtime.project, runtime.depot, runtime.sysimage) == (
        layout.build_julia_path("1.13.2"),
        project,
        layout.depot,
        layout.sysimage,
    )


@pytest.mark.parametrize("missing", ["julia", "a package", "the sysimage"])
def test_a_home_missing_a_part_is_not_the_runtime(tmp_path: Path, missing: str) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, encode_version_slug, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    home = tmp_path / "home"
    _provision(home, project)
    layout = RuntimeLayout(home)
    if missing == "julia":
        layout.build_julia_path("1.13.2").unlink()
    elif missing == "a package":
        slug = encode_version_slug(
            "87dc4568-4c63-4d18-b0c0-bb2238e4078b", "096cba93cdc8dd80451b7fa1cabfe3f34572f998"
        )
        (layout.depot / "packages" / "HiGHS" / slug).rmdir()
    else:
        layout.sysimage.unlink()

    # Act
    runtime = find_runtime(layout, project, "1.13.2", path="")

    # Assert
    assert runtime is None


def test_a_home_provisioned_with_another_julia_is_not_the_runtime(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    home = tmp_path / "home"
    _provision(home, project, version="1.13.1")

    # Act
    runtime = find_runtime(RuntimeLayout(home), project, "1.13.2", path="")

    # Assert
    assert runtime is None


def test_a_sysimage_built_from_another_manifest_is_not_the_runtime(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    home = tmp_path / "home"
    _provision(home, project)
    RuntimeLayout(home).sysimage_stamp.write_text("0" * 64, encoding="utf-8")

    # Act
    runtime = find_runtime(RuntimeLayout(home), project, "1.13.2", path="")

    # Assert
    assert runtime is None


def _julia_on_a_path(directory: Path) -> Path:
    name = "julia.exe" if sys.platform == "win32" else "julia"
    return _executable(directory / name)


def test_a_julia_on_the_path_with_the_project_instantiated_is_the_runtime(
    tmp_path: Path,
) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    julia = _julia_on_a_path(tmp_path / "bin")
    depot = tmp_path / "depot"
    _instantiate(depot, project / "Manifest.toml")

    # Act
    runtime = find_runtime(
        RuntimeLayout(tmp_path / "no-home"),
        project,
        "1.13.2",
        path=str(julia.parent),
        depot_path=f"{depot}{os.pathsep}",
    )

    # Assert
    assert runtime is not None
    assert (runtime.julia, runtime.project, runtime.depot, runtime.sysimage) == (
        julia,
        project,
        None,
        None,
    )


def test_a_julia_on_the_path_finds_the_project_in_any_depot_it_names(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    julia = _julia_on_a_path(tmp_path / "bin")
    empty, filled = tmp_path / "empty", tmp_path / "filled"
    empty.mkdir()
    _instantiate(filled, project / "Manifest.toml")

    # Act
    runtime = find_runtime(
        RuntimeLayout(tmp_path / "no-home"),
        project,
        "1.13.2",
        path=str(julia.parent),
        depot_path=f"{empty}{os.pathsep}{filled}",
    )

    # Assert
    assert runtime is not None


def test_a_julia_on_the_path_uses_the_default_depot_when_none_is_named(
    tmp_path: Path,
) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    julia = _julia_on_a_path(tmp_path / "bin")
    _instantiate(tmp_path / "user" / ".julia", project / "Manifest.toml")

    # Act
    runtime = find_runtime(
        RuntimeLayout(tmp_path / "no-home"),
        project,
        "1.13.2",
        path=str(julia.parent),
        depot_path=None,
        user_home=tmp_path / "user",
    )

    # Assert
    assert runtime is not None


def test_a_julia_on_the_path_without_the_project_is_not_the_runtime(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import RuntimeLayout, find_runtime

    project = _write_manifest(tmp_path / "project" / "Manifest.toml").parent
    julia = _julia_on_a_path(tmp_path / "bin")
    depot = tmp_path / "depot"
    _instantiate(depot, project / "Manifest.toml", leave_out="PowerSystems")

    # Act
    runtime = find_runtime(
        RuntimeLayout(tmp_path / "no-home"),
        project,
        "1.13.2",
        path=str(julia.parent),
        depot_path=str(depot),
    )

    # Assert
    assert runtime is None


def test_the_runtime_is_started_with_its_project_sysimage_and_heap_size_hint(
    tmp_path: Path,
) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import Runtime

    runtime = Runtime(
        julia=tmp_path / "julia",
        project=tmp_path / "project",
        depot=tmp_path / "depot",
        sysimage=tmp_path / "sienna.so",
    )

    # Act
    command = runtime.build_command(tmp_path / "run", heap_size_hint_bytes=1_073_741_824)

    # Assert
    assert command == [
        str(tmp_path / "julia"),
        "--startup-file=no",
        f"--project={tmp_path / 'project'}",
        f"--sysimage={tmp_path / 'sienna.so'}",
        "--compiled-modules=existing",
        "--pkgimages=existing",
        "--heap-size-hint=1073741824",
        str(tmp_path / "project" / "solve.jl"),
        str(tmp_path / "run"),
    ]
    assert runtime.build_environment({"PATH": "/bin"}) == {
        "PATH": "/bin",
        "JULIA_DEPOT_PATH": str(tmp_path / "depot"),
    }


def test_a_runtime_on_the_path_keeps_the_callers_depot(tmp_path: Path) -> None:
    # Arrange
    from tz_ps_solver_sienna.runtime import Runtime

    runtime = Runtime(julia=tmp_path / "julia", project=tmp_path / "project")

    # Act
    command = runtime.build_command(tmp_path / "run", heap_size_hint_bytes=1024)

    # Assert
    assert not any(part.startswith("--sysimage") for part in command)
    assert runtime.build_environment({"JULIA_DEPOT_PATH": "/depot"}) == {
        "JULIA_DEPOT_PATH": "/depot"
    }


def test_a_command_that_cannot_start_is_a_provisioning_error(tmp_path: Path) -> None:
    # Arrange
    missing = tmp_path / "no-such-juliaup"

    # Act / Assert
    with pytest.raises(ProvisioningError, match="no-such-juliaup"):
        SubprocessRunner().run([str(missing), "--version"], {})
