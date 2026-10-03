from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_http.config import HttpServerConfig

from tz_ps_composer.logging_config import LoggingConfig

_REPOSITORY = Path(__file__).resolve().parents[2]
_DEPLOY = _REPOSITORY / "deploy"

# Stands in for the console script: records each invocation's process id and arguments,
# one line per call, and fails the command named in FAKE_FAILS.
_FAKE_COMPOSER = """#!/bin/sh
echo "$$ $*" >> "$FAKE_CALLS"
[ "$1" != "$FAKE_FAILS" ]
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


def test_the_image_declares_data_a_volume_git_may_open_whoever_owns_it() -> None:
    # Act
    instructions = [
        line.strip()
        for line in (_REPOSITORY / "Dockerfile").read_text(encoding="utf-8").splitlines()
    ]

    # Assert
    assert 'VOLUME ["/data"]' in instructions
    assert any("safe.directory" in line and "'*'" in line for line in instructions)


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
        self.calls = [tuple(line.split(" ", 1)) for line in lines]

    @property
    def commands(self) -> list[str]:
        return [command for _, command in self.calls]


def _run_entrypoint(tmp_path: Path, *, seed: str | None, fails: str = "") -> _EntrypointRun:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "tz-ps-composer"
    fake.write_text(_FAKE_COMPOSER, encoding="utf-8")
    fake.chmod(0o755)
    calls = tmp_path / "calls"
    environment = {
        "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
        "FAKE_CALLS": str(calls),
        "FAKE_FAILS": fails,
    }
    if seed is not None:
        environment["TZ_PS_COMPOSER_SEED"] = seed
    process = subprocess.Popen(
        ["/bin/sh", str(_DEPLOY / "entrypoint.sh")],
        env=environment,
        stderr=subprocess.PIPE,
        text=True,
    )
    _, stderr = process.communicate(timeout=30)
    return _EntrypointRun(process, stderr, calls)


def test_the_entrypoint_seeds_before_it_serves_when_asked(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1")

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["seed", "serve --no-open"]


@pytest.mark.parametrize("seed", [None, ""], ids=["unset", "empty"])
def test_the_entrypoint_serves_without_seeding_unless_asked(
    tmp_path: Path, seed: str | None
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=seed)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["serve --no-open"]


def test_the_entrypoint_does_not_serve_when_seeding_fails(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", fails="seed")

    # Assert
    assert run.returncode != 0
    assert run.commands == ["seed"]


def test_serve_takes_over_the_entrypoint_process_so_it_receives_the_stop_signal(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=None)

    # Assert
    assert run.calls == [(str(run.pid), "serve --no-open")]
