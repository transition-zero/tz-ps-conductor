"""``tz-ps-composer provision sienna`` with a fake container CLI, so no test pulls an image or
needs a container runtime."""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from tz_ps_app.__main__ import main
from tz_ps_ports import ProvisioningError, SolverDependencies
from tz_ps_solver_sienna import SiennaSolver, solver
from tz_ps_solver_sienna.pins import Pins, read_pins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_IMAGE = "ghcr.io/example/sienna-runtime"
_DIGEST = "sha256:" + "a" * 64
_OTHER_DIGEST = "sha256:" + "b" * 64
# On Windows, shutil.which finds a command by the extensions PATHEXT names.
_EXE = ".exe" if sys.platform == "win32" else ""


@dataclass
class _FakeContainerCli:
    """Answers ``version``, ``pull`` and ``image inspect`` as a container CLI whose daemon
    runs would, and records each call. ``served`` is the digest the registry holds under the
    pinned reference."""

    served: str | None
    pulled: bool = False
    calls: list[tuple[str, ...]] = field(default_factory=list)

    def run(self, command: Sequence[str]) -> None:
        self.calls.append(tuple(command))
        if command[1] == "pull":
            self.pulled = self.served is not None
            if not self.pulled:
                raise ProvisioningError(f"{' '.join(command)} exited with code 1")

    def read_output(self, command: Sequence[str]) -> str:
        self.calls.append(tuple(command))
        if command[1] == "version":
            return ""
        assert tuple(command[1:3]) == ("image", "inspect")
        if not self.pulled:
            raise ProvisioningError(f"{' '.join(command)} exited with code 1")
        return json.dumps([f"{_IMAGE}@{self.served}"])


def _use_a_machine_with_docker(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, served: str | None
) -> _FakeContainerCli:
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    docker = bin_directory / f"docker{_EXE}"
    docker.write_text("#!/bin/sh\n", encoding="utf-8")
    docker.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_directory))
    cli = _FakeContainerCli(served)
    monkeypatch.setattr(solver, "read_pins", lambda: Pins(_IMAGE, _DIGEST))
    monkeypatch.setattr(solver, "SubprocessRunner", lambda **_: cli)
    return cli


def _is_provisioned() -> bool:
    return SiennaSolver(SolverDependencies(InMemoryObjectStore())).is_provisioned()


def test_provisioning_pulls_the_pinned_image_by_digest(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    cli = _use_a_machine_with_docker(monkeypatch, tmp_path, served=_DIGEST)
    docker = str(tmp_path / "bin" / f"docker{_EXE}")

    # Act
    main(["provision", "sienna"])

    # Assert
    assert cli.calls[0] == (docker, "pull", f"{_IMAGE}@{_DIGEST}")
    assert cli.calls[1][:4] == (docker, "image", "inspect", "--format")
    assert cli.calls[1][-1] == f"{_IMAGE}@{_DIGEST}"
    assert _is_provisioned() is True


def test_provisioning_refuses_an_image_whose_digest_is_not_the_pinned_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    _use_a_machine_with_docker(monkeypatch, tmp_path, served=_OTHER_DIGEST)

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "sienna"])

    # Assert
    assert exit_info.value.code == 1
    error = capsys.readouterr().err
    assert _DIGEST in error
    assert _OTHER_DIGEST in error


def test_provisioning_reports_a_pull_that_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    _use_a_machine_with_docker(monkeypatch, tmp_path, served=None)

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "sienna"])

    # Assert
    assert exit_info.value.code == 1
    assert "pull" in capsys.readouterr().err
    assert _is_provisioned() is False


def test_a_pull_that_fails_names_the_login_remedy(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    _use_a_machine_with_docker(monkeypatch, tmp_path, served=None)

    # Act
    with pytest.raises(SystemExit):
        main(["provision", "sienna"])

    # Assert
    error = capsys.readouterr().err
    assert "docker login ghcr.io" in error
    assert "read:packages" in error


def test_provisioning_with_no_container_cli_names_the_remedy(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    empty = tmp_path / "empty-path"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "sienna"])

    # Assert
    assert exit_info.value.code == 1
    assert "Docker Desktop or Podman" in capsys.readouterr().err


def test_the_committed_pins_name_an_image_by_digest() -> None:
    # Act
    pins = read_pins()

    # Assert
    assert pins.image.startswith("ghcr.io/transition-zero/")
    assert re.fullmatch(r"sha256:[0-9a-f]{64}", pins.digest)
    assert pins.reference == f"{pins.image}@{pins.digest}"


def test_a_framework_whose_solver_has_no_runtime_is_refused(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["provision", "pypsa"])

    # Assert
    assert exit_info.value.code == 2
    assert "pypsa" in capsys.readouterr().err
