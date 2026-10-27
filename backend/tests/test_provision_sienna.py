"""``tz-ps-composer provision sienna`` with a fake download source and a fake command runner,
so no test downloads anything or starts Julia."""

from __future__ import annotations

import hashlib
import io
import os
import sys
import tarfile
import tomllib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from tz_ps_app.__main__ import main
from tz_ps_ports import SolverDependencies
from tz_ps_solver_sienna import SiennaSolver, solver
from tz_ps_solver_sienna.pins import Pins, find_platform_key, read_pins
from tz_ps_solver_sienna.runtime import PROJECT, RuntimeLayout, encode_version_slug
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_JULIAUP_URL = "https://example.invalid/juliaup.tar.gz"
_JULIA_URL = "https://example.invalid/julia.tar.gz"
_JULIA_VERSION = "1.13.2"
_PROFILES = (".profile", ".bashrc", ".bash_profile", ".zshrc", ".zprofile")
# On Windows the layout looks for juliaup.exe and julia.exe.
_EXE = ".exe" if sys.platform == "win32" else ""


def _build_archive(members: Mapping[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, content in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mode = 0o755
            archive.addfile(info, io.BytesIO(content))
    return buffer.getvalue()


_JULIAUP_ARCHIVE = _build_archive(
    {f"./juliaup{_EXE}": b"#!/bin/sh\n", f"./julia{_EXE}": b"#!/bin/sh\n"}
)
_JULIA_ARCHIVE = _build_archive({f"julia-{_JULIA_VERSION}/bin/julia{_EXE}": b"#!/bin/sh\n"})


def _write_pins(path: Path, *, juliaup: bytes, julia: bytes) -> Path:
    key = find_platform_key()
    path.write_text(
        f'[juliaup]\nversion = "1.22.7"\n\n'
        f'[juliaup.downloads.{key}]\nurl = "{_JULIAUP_URL}"\n'
        f'sha256 = "{hashlib.sha256(juliaup).hexdigest()}"\n\n'
        f'[julia]\nversion = "{_JULIA_VERSION}"\n\n'
        f'[julia.downloads.{key}]\nurl = "{_JULIA_URL}"\n'
        f'sha256 = "{hashlib.sha256(julia).hexdigest()}"\n',
        encoding="utf-8",
    )
    return path


class _FakeFetcher:
    def __init__(self, served: Mapping[str, bytes]) -> None:
        self._served = served

    def write_from_url(self, url: str, destination: Path) -> None:
        destination.write_bytes(self._served[url])


@dataclass(frozen=True)
class _Call:
    command: tuple[str, ...]
    environment: dict[str, str]


@dataclass
class _FakeRunner:
    """Does what juliaup and Julia would do to the files that matter, and records each
    call."""

    calls: list[_Call] = field(default_factory=list)

    def run(self, command: Sequence[str], environment: Mapping[str, str]) -> None:
        self.calls.append(_Call(tuple(command), dict(environment)))
        if command[-1] == "using Pkg; Pkg.instantiate()":
            project = Path(next(p for p in command if p.startswith("--project=")).split("=")[1])
            _install_packages(project / "Manifest.toml", Path(environment["JULIA_DEPOT_PATH"]))
        elif list(command[-2:-1]) == [str(PROJECT / "build_sysimage.jl")]:
            Path(command[-1]).write_bytes(b"sysimage")


def _install_packages(manifest: Path, depot: Path) -> None:
    with manifest.open("rb") as file:
        deps = tomllib.load(file)["deps"]
    for name, (entry,) in deps.items():
        if "git-tree-sha1" in entry:
            slug = encode_version_slug(entry["uuid"], entry["git-tree-sha1"])
            (depot / "packages" / name / slug).mkdir(parents=True, exist_ok=True)


@dataclass(frozen=True)
class _Machine:
    home: Path
    layout: RuntimeLayout
    runner: _FakeRunner


def _use_a_machine_with_no_julia(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    home: Path,
    *,
    served: Mapping[str, bytes],
) -> _Machine:
    pins_file = _write_pins(tmp_path / "pins.toml", juliaup=_JULIAUP_ARCHIVE, julia=_JULIA_ARCHIVE)
    pins: Pins = read_pins(pins_file)
    runner = _FakeRunner()
    monkeypatch.setattr(solver, "read_pins", lambda: pins)
    monkeypatch.setattr(solver, "UrlFetcher", lambda: _FakeFetcher(served))
    monkeypatch.setattr(solver, "SubprocessRunner", lambda: runner)
    empty = tmp_path / "empty-path"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)
    return _Machine(home, RuntimeLayout.build_for_user_home(home), runner)


def _is_provisioned() -> bool:
    return SiennaSolver(SolverDependencies(InMemoryObjectStore())).is_provisioned()


def _list_left(directory: Path) -> list[str]:
    return sorted(path.name for path in directory.rglob("*") if path.name.startswith(".download"))


def test_provisioning_installs_julia_the_project_and_a_sysimage(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, isolated_home: Path
) -> None:
    # Arrange
    machine = _use_a_machine_with_no_julia(
        monkeypatch,
        tmp_path,
        isolated_home,
        served={_JULIAUP_URL: _JULIAUP_ARCHIVE, _JULIA_URL: _JULIA_ARCHIVE},
    )
    layout = machine.layout
    julia = str(layout.build_julia_path(_JULIA_VERSION))
    juliaup = str(layout.juliaup)

    # Act
    main(["provision", "sienna"])

    # Assert
    assert Path(juliaup).is_file()
    assert Path(julia).is_file()
    assert [call.command[:4] for call in machine.runner.calls] == [
        (juliaup, "link", "sienna", julia),
        (juliaup, "default", "sienna"),
        (julia, "--startup-file=no", f"--project={PROJECT}", "-e"),
        (julia, "--startup-file=no", f"--project={PROJECT / 'sysimage'}", "-e"),
        (julia, "--startup-file=no", f"--project={PROJECT}", str(PROJECT / "build_sysimage.jl")),
    ]
    assert machine.runner.calls[-1].command[-1] == str(layout.sysimage)
    assert {
        (call.environment["JULIAUP_DEPOT_PATH"], call.environment["JULIA_DEPOT_PATH"])
        for call in machine.runner.calls
    } == {(str(layout.juliaup_depot), str(layout.depot))}
    assert machine.runner.calls[-1].environment["JULIA_LOAD_PATH"] == os.pathsep.join(
        ["@", str(PROJECT / "sysimage"), "@stdlib"]
    )
    assert _is_provisioned() is True
    assert not (isolated_home / ".julia").exists()
    assert [name for name in _PROFILES if (isolated_home / name).exists()] == []
    assert _list_left(isolated_home) == []


@pytest.mark.parametrize(
    ("download", "url"), [("juliaup download", _JULIAUP_URL), ("Julia download", _JULIA_URL)]
)
def test_provisioning_refuses_a_download_whose_checksum_does_not_match(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    isolated_home: Path,
    capsys: pytest.CaptureFixture[str],
    download: str,
    url: str,
) -> None:
    # Arrange
    # A whole archive, holding what the genuine one holds and one file more, so only the
    # checksum tells them apart.
    genuine = {_JULIAUP_URL: _JULIAUP_ARCHIVE, _JULIA_URL: _JULIA_ARCHIVE}[url]
    with tarfile.open(fileobj=io.BytesIO(genuine), mode="r:gz") as archive:
        members = {m.name: archive.extractfile(m).read() for m in archive if m.isfile()}  # type: ignore[union-attr]
    tampered = _build_archive({**members, "./planted": b"#!/bin/sh\n"})
    served = {_JULIAUP_URL: _JULIAUP_ARCHIVE, _JULIA_URL: _JULIA_ARCHIVE, url: tampered}
    machine = _use_a_machine_with_no_julia(monkeypatch, tmp_path, isolated_home, served=served)

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "sienna"])

    # Assert
    assert exit_info.value.code == 1
    assert download in capsys.readouterr().err
    assert machine.runner.calls == []
    assert _list_left(isolated_home) == []
    assert _is_provisioned() is False


def test_the_committed_pins_name_one_julia_for_the_manifest_and_every_platform() -> None:
    # Arrange
    with (PROJECT / "Manifest.toml").open("rb") as file:
        julia_version = tomllib.load(file)["julia_version"]

    # Act
    pins = read_pins()

    # Assert
    assert pins.julia_version == julia_version
    platforms = {"macos-aarch64", "linux-x86_64", "windows-x86_64"}
    for tool in ("juliaup", "julia"):
        assert set(pins.downloads[tool]) == platforms
        for download in pins.downloads[tool].values():
            assert download.url.startswith("https://")
            assert len(download.sha256) == 64
            int(download.sha256, 16)


def test_a_framework_whose_solver_has_no_runtime_is_refused(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "pypsa"])

    # Assert
    assert exit_info.value.code == 2
    assert "pypsa" in capsys.readouterr().err
