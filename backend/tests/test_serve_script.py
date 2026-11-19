from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SERVE = BACKEND / "scripts" / "serve.sh"
_WAREHOUSE_URL = "postgresql+asyncpg://composer@db-host/composer"
_RESTORE_LOCKED_HIGHS = " --reinstall-package highspy --reinstall-package highspy-extras"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="serve.sh is a bash script, run on Linux and macOS"
)

# Stands in for uv: records each call's arguments and the config it would serve with.
_FAKE_UV = """#!/bin/sh
echo "$*" >> "$FAKE_CALLS"
echo "$TZ_PS_CONDUCTOR_CONFIG" > "$FAKE_CONFIG"
"""


class _ServeRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[str]
    config: dict[str, dict[str, object]] | None


def _venv(tmp_path: Path) -> Path:
    return tmp_path / "venv"


def _install_private_highs(tmp_path: Path) -> None:
    site_packages = _venv(tmp_path) / "lib" / "python3.13" / "site-packages"
    (site_packages / "tz_highspy-1.15.1.dist-info").mkdir(parents=True)


def _run_serve(tmp_path: Path, environment: dict[str, str]) -> _ServeRun:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "uv"
    fake.write_text(_FAKE_UV, encoding="utf-8")
    fake.chmod(0o755)
    calls, config = tmp_path / "calls", tmp_path / "config"
    process = subprocess.run(
        [str(_SERVE)],
        env={
            "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "FAKE_CALLS": str(calls),
            "FAKE_CONFIG": str(config),
            "UV_PROJECT_ENVIRONMENT": str(_venv(tmp_path)),
            **environment,
        },
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
    )
    served = json.loads(config.read_text(encoding="utf-8")) if config.exists() else None
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _ServeRun(process.returncode, process.stderr, lines, served)


def test_serve_installs_the_git_database_by_default(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {})

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra git"
    assert run.config is not None
    assert "warehouse_kind" not in run.config["storage"]


def test_serve_installs_postgresql_alone_and_serves_the_named_database(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"DATABASE": "postgresql", "WAREHOUSE_URL": _WAREHOUSE_URL})

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra postgresql"
    assert run.config is not None
    assert run.config["storage"]["warehouse_kind"] == "POSTGRESQL"
    assert run.config["storage"]["warehouse_settings"] == {"url": _WAREHOUSE_URL}


def test_serve_refuses_postgresql_with_no_database_to_serve(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"DATABASE": "postgresql"})

    # Assert
    assert run.returncode == 64
    assert "WAREHOUSE_URL" in run.stderr
    assert run.calls == []


def test_serve_keeps_a_config_the_caller_set(tmp_path: Path) -> None:
    # Arrange
    config = {
        "storage": {
            "warehouse_kind": "POSTGRESQL",
            "warehouse_settings": {"url": _WAREHOUSE_URL},
        }
    }

    # Act
    run = _run_serve(
        tmp_path, {"DATABASE": "postgresql", "TZ_PS_CONDUCTOR_CONFIG": json.dumps(config)}
    )

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra postgresql"
    assert run.config == config


def test_serve_keeps_the_locked_solver_unless_asked(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {})

    # Assert
    assert run.returncode == 0
    assert not any("tz-highspy" in call for call in run.calls)
    assert run.calls[-1] == "run --no-sync tz-ps-http"


@pytest.mark.parametrize("calliope", ["", "1"])
def test_serve_reinstalls_the_locked_solver_the_private_build_overwrote(
    tmp_path: Path, calliope: str
) -> None:
    # Arrange
    _install_private_highs(tmp_path)

    # Act
    run = _run_serve(tmp_path, {"CALLIOPE": calliope})

    # Assert
    assert run.returncode == 0
    assert run.calls[0].endswith(_RESTORE_LOCKED_HIGHS)


def test_serve_leaves_the_private_build_to_overwrite_the_locked_solver(tmp_path: Path) -> None:
    # Arrange
    _install_private_highs(tmp_path)

    # Act
    run = _run_serve(tmp_path, {"TZ_HIGHSPY": "1"})

    # Assert
    assert run.returncode == 0
    assert "--reinstall-package highspy" not in run.calls[0]


def test_serve_installs_the_private_solver_after_the_sync(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"TZ_HIGHSPY": "1"})

    # Assert
    assert run.returncode == 0
    assert run.calls[0].startswith("sync ")
    install = run.calls[1]
    assert install.startswith("pip install ")
    assert "--no-deps" in install.split()
    assert f"--python {_venv(tmp_path)}" in install
    assert "--default-index" in install
    assert (
        "https://oauth2accesstoken@europe-west4-python.pkg.dev/tz-ml-dev/tz-python/simple/"
        in install
    )
    assert "tz-highspy" in install.split()
    assert "tz-highspy-extras" in install.split()
    assert not any("==" in part for part in install.split())
    assert run.calls[-1] == "run --no-sync tz-ps-http"


def test_serve_refuses_a_database_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"DATABASE": "sqlite"})

    # Assert
    assert run.returncode == 64
    assert "not 'sqlite'" in run.stderr
    assert run.calls == []
