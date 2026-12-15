from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_http.config import HttpServerConfig
from tz_ps_http.mcp import McpConfig
from tz_ps_testing.paths import REPOSITORY

from tz_ps_conductor.logging_config import LoggingConfig

_DEPLOY = REPOSITORY / "deploy"

_DATABASES = ["git", "postgresql"]

_POSIX_ONLY = pytest.mark.skipif(
    sys.platform == "win32",
    reason="the entrypoint is a POSIX shell script that only ever runs in the Linux image",
)
_NOT_ROOT = pytest.mark.skipif(
    hasattr(os, "geteuid") and os.geteuid() == 0,
    reason="root can write to a folder whatever its mode",
)

# Stands in for both console scripts: records each invocation's process id, program and
# arguments, one line per call.
_FAKE_SCRIPT = """#!/bin/sh
echo "$$ ${0##*/} $*" >> "$FAKE_CALLS"
if [ -n "${FAKE_CONFIG_OUT:-}" ]; then
  printf '%s' "${TZ_PS_CONDUCTOR_CONFIG-}" > "$FAKE_CONFIG_OUT"
fi
"""


def _read_deploy_config(database: str = "git") -> dict[str, object]:
    path = _DEPLOY / f"config.{database}.json"
    document: dict[str, object] = json.loads(path.read_text(encoding="utf-8"))
    return document


@pytest.mark.parametrize("database", _DATABASES)
def test_the_image_config_names_only_keys_a_package_claims(database: str) -> None:
    # Arrange
    claimed = {StorageConfig.key, HttpServerConfig.key, McpConfig.key, LoggingConfig.key}

    # Act
    document = _read_deploy_config(database)

    # Assert
    assert set(document) == claimed


def test_the_image_keeps_every_version_under_data() -> None:
    # Act
    storage = StorageConfig.model_validate(_read_deploy_config()["storage"])

    # Assert
    assert storage.root_path == "/data"
    assert storage.warehouse_kind == WarehouseKind.GIT


def test_the_postgresql_image_needs_the_deployment_to_name_its_database() -> None:
    # Act
    storage = _read_deploy_config("postgresql")["storage"]

    # Assert
    assert isinstance(storage, dict)
    assert storage["warehouse_kind"] == WarehouseKind.POSTGRESQL.value
    with pytest.raises(ValidationError, match=r"warehouse_settings\.url\s+Field required"):
        StorageConfig.model_validate(storage)


def _read_runtime_instructions() -> list[str]:
    """The last stage's instructions as Docker reads them, each continued line joined."""
    lines = (REPOSITORY / "Dockerfile").read_text(encoding="utf-8").splitlines()
    last_stage = max(index for index, line in enumerate(lines) if line.startswith("FROM "))
    joined = "\n".join(lines[last_stage:]).replace("\\\n", " ")
    return [line.strip() for line in joined.splitlines()]


def test_the_image_carries_the_licence_and_the_notice() -> None:
    # Act
    instructions = _read_runtime_instructions()

    # Assert
    assert "COPY LICENSE NOTICE /app/" in instructions


def test_the_notices_list_the_debian_packages_after_the_last_one_is_installed() -> None:
    # Arrange
    instructions = _read_runtime_instructions()

    # Act
    notices = next(
        index for index, line in enumerate(instructions) if "write_third_party_notices.py" in line
    )
    installs = [index for index, line in enumerate(instructions) if "apt-get install" in line]

    # Assert
    assert "--debian-packages" in instructions[notices]
    assert installs
    assert max(installs) < notices


def test_the_image_takes_its_database_as_a_build_argument_that_defaults_to_git() -> None:
    # Act
    instructions = _read_runtime_instructions()

    # Assert
    assert "ARG DATABASE=git" in instructions
    assert any(
        line.startswith("ENV TZ_PS_CONDUCTOR_CONFIG=/app/deploy/config.${DATABASE}.json")
        for line in instructions
    )


class _CommandRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[str]


def _run_instruction(marker: str, database: str, tmp_path: Path) -> _CommandRun:
    """Runs the one RUN of the last stage that holds ``marker``, with stand-ins for every
    program that would change the machine."""
    [command] = [
        line.removeprefix("RUN ")
        for line in _read_runtime_instructions()
        if line.startswith("RUN ") and marker in line
    ]
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for program in ("apt-get", "git", "pip", "python", "rm"):
        fake = bin_dir / program
        fake.write_text('#!/bin/sh\necho "${0##*/} $*" >> "$FAKE_CALLS"\n', encoding="utf-8")
        fake.chmod(0o755)
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "tz_ps_conductor-1.0.0-py3-none-any.whl").touch()
    calls = tmp_path / "calls"
    process = subprocess.run(
        ["sh", "-c", command.replace("/tmp/dist", str(dist))],
        env={
            "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "DATABASE": database,
            "FAKE_CALLS": str(calls),
        },
        capture_output=True,
        text=True,
        timeout=30,
    )
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _CommandRun(process.returncode, process.stderr, lines)


@_POSIX_ONLY
@pytest.mark.parametrize("database", _DATABASES)
def test_the_image_accepts_each_database(database: str, tmp_path: Path) -> None:
    # Act
    run = _run_instruction("DATABASE must be", database, tmp_path)

    # Assert
    assert run.returncode == 0


@_POSIX_ONLY
def test_the_image_refuses_a_database_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_instruction("DATABASE must be", "sqlite", tmp_path)

    # Assert
    assert run.returncode == 64
    assert "not 'sqlite'" in run.stderr


@_POSIX_ONLY
@pytest.mark.parametrize(("database", "is_installed"), [("git", True), ("postgresql", False)])
def test_only_the_git_image_installs_git(database: str, is_installed: bool, tmp_path: Path) -> None:
    # Act
    run = _run_instruction("apt-get install", database, tmp_path)

    # Assert
    assert run.returncode == 0
    is_git_installed = "apt-get install -y --no-install-recommends git" in run.calls
    assert is_git_installed is is_installed


@_POSIX_ONLY
@pytest.mark.parametrize(
    ("database", "requirement"),
    [("git", "py3-none-any.whl"), ("postgresql", "py3-none-any.whl[postgresql]")],
)
def test_the_image_installs_the_wheel_with_the_extra_of_its_database(
    database: str, requirement: str, tmp_path: Path
) -> None:
    # Act
    run = _run_instruction("pip install", database, tmp_path)

    # Assert
    assert run.returncode == 0
    [install] = [call for call in run.calls if call.startswith("pip install")]
    assert install.endswith(requirement)


@_POSIX_ONLY
@pytest.mark.parametrize(("database", "is_installed"), [("git", False), ("postgresql", True)])
def test_only_the_postgresql_image_installs_the_duckdb_postgres_extension(
    database: str, is_installed: bool, tmp_path: Path
) -> None:
    # Act
    run = _run_instruction("INSTALL postgres", database, tmp_path)

    # Assert
    assert run.returncode == 0
    assert any(call.startswith("python ") for call in run.calls) is is_installed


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


@pytest.mark.parametrize("database", _DATABASES)
def test_the_image_opens_mcp_on_every_interface_at_its_own_port(database: str) -> None:
    # Act
    mcp = McpConfig.model_validate(_read_deploy_config(database)["mcp"])

    # Assert
    assert (mcp.own_port, mcp.own_host) == (True, "0.0.0.0")


def test_the_image_logs_to_the_console_and_to_a_file_on_the_volume() -> None:
    # Act
    logging = LoggingConfig.model_validate(_read_deploy_config()["logging"])

    # Assert
    assert logging.console_level == "INFO"
    assert logging.file is not None
    assert logging.file.path == "/data/logs/tz-ps-conductor.log"
    assert logging.file.level == "INFO"


class _EntrypointRun:
    def __init__(
        self, process: subprocess.Popen[str], stderr: str, calls: Path, config: str
    ) -> None:
        self.pid = process.pid
        self.returncode = process.returncode
        self.stderr = stderr
        self.config = config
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
    data_writable: bool = True,
    desktop_config: str | None = None,
    image_config: Path | None = None,
) -> _EntrypointRun:
    data = tmp_path / "data"
    data.mkdir(mode=0o755 if data_writable else 0o555)
    if desktop_config is not None:
        (data / "config.json").write_text(desktop_config, encoding="utf-8")
    # The script names /data, which a test host need not have, so it runs from a copy that
    # names a folder under tmp_path instead.
    original = (_DEPLOY / "entrypoint.sh").read_text(encoding="utf-8")
    assert "/data" in original
    entrypoint = tmp_path / "entrypoint.sh"
    entrypoint.write_text(original.replace("/data", str(data)), encoding="utf-8")
    entrypoint.chmod(0o755)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for program in ("tz-ps-conductor", "tz-ps-http"):
        fake = bin_dir / program
        fake.write_text(_FAKE_SCRIPT, encoding="utf-8")
        fake.chmod(0o755)
    # The PATH below may hold no python3 where uv installs the only Python.
    python3 = bin_dir / "python3"
    python3.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n', encoding="utf-8")
    python3.chmod(0o755)
    calls = tmp_path / "calls"
    config_out = tmp_path / "config-out"
    environment = {
        "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
        "FAKE_CALLS": str(calls),
        "FAKE_CONFIG_OUT": str(config_out),
    }
    if image_config is not None:
        environment["TZ_PS_CONDUCTOR_CONFIG"] = str(image_config)
    if seed is not None:
        environment["TZ_PS_CONDUCTOR_SEED"] = seed
    if mode is not None:
        environment["TZ_PS_CONDUCTOR_MODE"] = mode
    process = subprocess.Popen(
        [str(entrypoint)],
        env=environment,
        stderr=subprocess.PIPE,
        text=True,
    )
    _, stderr = process.communicate(timeout=30)
    data.chmod(0o755)
    config = config_out.read_text(encoding="utf-8") if config_out.exists() else ""
    return _EntrypointRun(process, stderr, calls, config)


@_POSIX_ONLY
@pytest.mark.parametrize("seed", [None, "", "1", "0"], ids=["unset", "empty", "on", "off"])
def test_the_entrypoint_runs_no_seed_command_whatever_the_seed_variable_says(
    tmp_path: Path, seed: str | None
) -> None:
    """The server writes the demo project in its own start-up, and reads the variable
    itself, so the script passes it on rather than acting on it."""
    # Act
    run = _run_entrypoint(tmp_path, seed=seed)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-conductor serve --no-open"]


@_POSIX_ONLY
def test_serve_takes_over_the_entrypoint_process_so_it_receives_the_stop_signal(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=None)

    # Assert
    assert run.calls == [(str(run.pid), "tz-ps-conductor serve --no-open")]


@_POSIX_ONLY
@pytest.mark.parametrize("mode", [None, "", "app"], ids=["unset", "empty", "app"])
def test_the_entrypoint_serves_the_app_and_its_api_unless_told_otherwise(
    tmp_path: Path, mode: str | None
) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed=None, mode=mode)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-conductor serve --no-open"]


@_POSIX_ONLY
def test_the_entrypoint_serves_the_api_alone_in_api_mode(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", mode="api")

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.commands == ["tz-ps-http"]
    assert run.calls[-1][0] == str(run.pid)


@_POSIX_ONLY
def test_the_entrypoint_refuses_a_mode_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_entrypoint(tmp_path, seed="1", mode="frontend")

    # Assert
    assert run.returncode != 0
    assert run.commands == []
    assert "TZ_PS_CONDUCTOR_MODE" in run.stderr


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


@_POSIX_ONLY
def test_the_entrypoint_takes_only_mcp_enabled_from_the_desktop_config(
    tmp_path: Path,
) -> None:
    # Arrange
    image_config = tmp_path / "image.json"
    image_config.write_text(
        json.dumps(
            {
                "storage": {"root_path": "/data", "warehouse_kind": "GIT"},
                "http_server": {"host": "0.0.0.0", "port": 8080},
                "mcp": {"own_port": True},
                "logging": {"console_level": "INFO"},
            }
        ),
        encoding="utf-8",
    )
    desktop = json.dumps(
        {
            "http_server": {"host": "127.0.0.1"},
            "storage": {"root_path": "/home/someone"},
            "mcp": {"enabled": True, "import_folder": "/inbox"},
        }
    )

    # Act
    run = _run_entrypoint(tmp_path, seed=None, desktop_config=desktop, image_config=image_config)

    # Assert
    assert run.returncode == 0, run.stderr
    merged = json.loads(run.config)
    assert merged["http_server"] == {"host": "0.0.0.0", "port": 8080}
    assert merged["storage"]["root_path"] == "/data"
    assert merged["mcp"] == {"own_port": True, "enabled": True}


@_POSIX_ONLY
@pytest.mark.parametrize(
    "desktop_config", ['{"storage": {"root_path": "/home/someone"}}', "", " \n"]
)
def test_the_entrypoint_leaves_the_image_config_when_the_desktop_file_sets_no_mcp(
    tmp_path: Path, desktop_config: str
) -> None:
    # Arrange
    image_config = tmp_path / "image.json"
    image_config.write_text('{"http_server": {"host": "0.0.0.0"}}', encoding="utf-8")

    # Act
    run = _run_entrypoint(
        tmp_path,
        seed=None,
        desktop_config=desktop_config,
        image_config=image_config,
    )

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.config == str(image_config)


@_POSIX_ONLY
def test_the_entrypoint_refuses_a_desktop_config_whose_mcp_section_is_not_an_object(
    tmp_path: Path,
) -> None:
    # Arrange
    image_config = tmp_path / "image.json"
    image_config.write_text("{}", encoding="utf-8")

    # Act
    run = _run_entrypoint(
        tmp_path, seed=None, desktop_config='{"mcp": true}', image_config=image_config
    )

    # Assert
    assert run.returncode != 0
    assert run.commands == []
    assert "mcp must be a JSON object" in run.stderr
