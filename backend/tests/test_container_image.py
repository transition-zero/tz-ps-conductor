from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_http.config import HttpServerConfig

from tz_ps_composer.logging_config import LoggingConfig

_REPOSITORY = Path(__file__).resolve().parents[2]
_DEPLOY = _REPOSITORY / "deploy"

_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32",
    reason="the entrypoint is a POSIX shell script that only ever runs in the Linux image",
)
_NOT_ROOT = pytest.mark.skipif(
    hasattr(os, "geteuid") and os.geteuid() == 0,
    reason="root can write to a folder whatever its mode",
)

# Stands in for both console scripts: records each invocation's process id, program and
# arguments, one line per call, and fails the command named in FAKE_FAILS.
_FAKE_SCRIPT = """#!/bin/sh
echo "$$ ${0##*/} $*" >> "$FAKE_CALLS"
[ -z "$FAKE_FAILS" ] || [ "$1" != "$FAKE_FAILS" ]
"""


def _read_deploy_config() -> dict[str, object]:
    document: dict[str, object] = json.loads((_DEPLOY / "config.json").read_text(encoding="utf-8"))
    return document


def test_the_image_config_names_only_keys_a_package_claims() -> None:
    # Arrange
    claimed = {StorageConfig.key, HttpServerConfig.key, LoggingConfig.key}

    # Act
    document = _read_deploy_config()

    # Assert
    assert set(document) == claimed


def test_the_image_keeps_every_version_under_data() -> None:
    # Act
    storage = StorageConfig.model_validate(_read_deploy_config()["storage"])

    # Assert
    assert storage.root_path == "/data"
    assert storage.warehouse_kind is WarehouseKind.GIT


def _read_runtime_instructions() -> list[str]:
    lines = (_REPOSITORY / "Dockerfile").read_text(encoding="utf-8").splitlines()
    last_stage = max(index for index, line in enumerate(lines) if line.startswith("FROM "))
    return [line.strip() for line in lines[last_stage:]]


def test_the_image_serves_as_an_unprivileged_user_that_owns_the_data_volume() -> None:
    # Act
    instructions = _read_runtime_instructions()

    # Assert
    users = [line for line in instructions if line.startswith("USER ")]
    assert users[-1] == "USER 10001:10001"
    assert any("useradd" in line and "--uid 10001" in line for line in instructions)
    assert any("chown 10001:10001 /data" in line for line in instructions)
    assert 'VOLUME ["/data"]' in instructions


def test_the_image_installs_the_duckdb_postgres_extension_for_the_user_that_serves() -> None:
    """DuckDB installs an extension under the home folder of the user that runs it, and a
    container may have no network to download it from at runtime."""
    # Act
    instructions = _read_runtime_instructions()

    # Assert
    serving = max(index for index, line in enumerate(instructions) if line.startswith("USER "))
    installing = [
        index
        for index, line in enumerate(instructions)
        if line.startswith("RUN ") and "INSTALL postgres" in line
    ]
    assert installing != []
    assert min(installing) > serving


def test_git_trusts_the_data_volume_alone_whoever_owns_it() -> None:
    # Act
    trusted = [line for line in _read_runtime_instructions() if "safe.directory" in line]

    # Assert
    assert any("safe.directory /data" in line for line in trusted)
    assert any("safe.directory '/data/*'" in line for line in trusted)
    assert not any("'*'" in line for line in trusted)


def test_the_image_listens_on_every_interface_at_8080_for_its_own_origin() -> None:
    # Act
    http_server = HttpServerConfig.model_validate(_read_deploy_config()["http_server"])

    # Assert
    assert (http_server.host, http_server.port) == ("0.0.0.0", 8080)
    assert http_server.allowed_origins == []


def test_the_image_logs_to_the_console_and_to_a_file_on_the_volume() -> None:
    # Act
    logging = LoggingConfig.model_validate(_read_deploy_config()["logging"])

    # Assert
    assert logging.console_level == "INFO"
    assert logging.file is not None
    assert logging.file.path == "/data/logs/tz-ps-composer.log"
    assert logging.file.level == "INFO"


class _EntrypointRun:
    def __init__(self, process: subprocess.Popen[str], stderr: str, calls: Path) -> None:
        self.pid = process.pid
        self.returncode = process.returncode
        self.stderr = stderr
        lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
        self.calls = [tuple(line.rstrip().split(" ", 1)) for line in lines]

    @property
    def commands(self) -> list[str]:
        return [command for _, command in self.calls]


def _run_entrypoint(
    tmp_path: Path,
    *,
    seed: str | None,
    mode: str | None = None,
    fails: str = "",
    data_writable: bool = True,
) -> _EntrypointRun:
    data = tmp_path / "data"
    data.mkdir(mode=0o755 if data_writable else 0o555)
    # The script names /data, which a test host need not have, so it runs from a copy that
    # names a folder under tmp_path instead.
    original = (_DEPLOY / "entrypoint.sh").read_text(encoding="utf-8")
    assert "/data" in original
    entrypoint = tmp_path / "entrypoint.sh"
    entrypoint.write_text(original.replace("/data", str(data)), encoding="utf-8")
    entrypoint.chmod(0o755)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for program in ("tz-ps-composer", "tz-ps-http"):
        fake = bin_dir / program
        fake.write_text(_FAKE_SCRIPT, encoding="utf-8")
        fake.chmod(0o755)
    calls = tmp_path / "calls"
    environment = {
        "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
        "FAKE_CALLS": str(calls),
        "FAKE_FAILS": fails,
    }
    if seed is not None:
        environment["TZ_PS_COMPOSER_SEED"] = seed
    if mode is not None:
        environment["TZ_PS_COMPOSER_MODE"] = mode
    process = subprocess.Popen(
        [str(entrypoint)],
        env=environment,
        stderr=subprocess.PIPE,
        text=True,
    )
    _, stderr = process.communicate(timeout=30)
    data.chmod(0o755)
    return _EntrypointRun(process, stderr, calls)


@_POSIX_ONLY
def test_the_entrypoint_seeds_before_it_serves_when_asked(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1")

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-composer seed", "tz-ps-composer serve --no-open"]


@_POSIX_ONLY
@pytest.mark.parametrize("seed", [None, ""], ids=["unset", "empty"])
def test_the_entrypoint_serves_without_seeding_unless_asked(
    tmp_path: Path, seed: str | None
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=seed)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-composer serve --no-open"]


@_POSIX_ONLY
def test_the_entrypoint_does_not_serve_when_seeding_fails(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", fails="seed")

    # Assert
    assert run.returncode != 0
    assert run.commands == ["tz-ps-composer seed"]


@_POSIX_ONLY
def test_serve_takes_over_the_entrypoint_process_so_it_receives_the_stop_signal(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=None)

    # Assert
    assert run.calls == [(str(run.pid), "tz-ps-composer serve --no-open")]


@_POSIX_ONLY
@pytest.mark.parametrize("mode", [None, "", "app"], ids=["unset", "empty", "app"])
def test_the_entrypoint_serves_the_app_and_its_api_unless_told_otherwise(
    tmp_path: Path, mode: str | None
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=None, mode=mode)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-composer serve --no-open"]


@_POSIX_ONLY
def test_the_entrypoint_serves_the_api_alone_in_api_mode(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", mode="api")

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-composer seed", "tz-ps-http"]
    assert run.calls[-1][0] == str(run.pid)


@_POSIX_ONLY
def test_the_entrypoint_refuses_a_mode_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", mode="frontend")

    # Assert
    assert run.returncode != 0
    assert run.commands == []
    assert "TZ_PS_COMPOSER_MODE" in run.stderr


@_POSIX_ONLY
@_NOT_ROOT
def test_the_entrypoint_names_the_data_folder_when_it_cannot_write_there(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", data_writable=False)

    # Assert
    assert run.returncode == 73
    assert run.commands == []
    assert f"{tmp_path / 'data'} must be writable by UID {os.getuid()}" in run.stderr


@_POSIX_ONLY
@_NOT_ROOT
def test_the_entrypoint_refuses_an_unknown_mode_before_it_checks_the_data_folder(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", mode="frontend", data_writable=False)

    # Assert
    assert run.returncode == 64
