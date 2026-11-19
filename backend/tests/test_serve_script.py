from __future__ import annotations

import importlib.metadata
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import BACKEND

from tz_ps_conductor.seed import DEMO_DATA_ENTRY_POINT_GROUP

_SERVE = BACKEND / "scripts" / "serve.sh"
_WAREHOUSE_URL = "postgresql+asyncpg://composer@db-host/composer"
_EXTRA_MARKER = re.compile(r"""extra\s*==\s*["']([^"']+)["']""")

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="serve.sh is a bash script, run on Linux and macOS"
)

# Stands in for uv: records each call's arguments and the config it would serve with.
_FAKE_UV = """#!/bin/sh
echo "$*" >> "$FAKE_CALLS"
echo "$TZ_PS_COMPOSER_CONFIG" > "$FAKE_CONFIG"
"""


class _ServeRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[str]
    config: dict[str, dict[str, object]] | None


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
            **environment,
        },
        capture_output=True,
        text=True,
        timeout=30,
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
        tmp_path, {"DATABASE": "postgresql", "TZ_PS_COMPOSER_CONFIG": json.dumps(config)}
    )

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra postgresql"
    assert run.config == config


def test_serve_refuses_a_database_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"DATABASE": "sqlite"})

    # Assert
    assert run.returncode == 64
    assert "not 'sqlite'" in run.stderr
    assert run.calls == []


def _normalise_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _read_extra_requirements(distribution: str, extra: str) -> set[str]:
    found = set()
    for requirement in importlib.metadata.requires(distribution) or ():
        name, _, marker = requirement.partition(";")
        if extra in _EXTRA_MARKER.findall(marker):
            found.add(_normalise_name(name.split("[")[0].strip()))
    return found


def _read_demo_data_distributions() -> set[str]:
    return {
        _normalise_name(entry_point.dist.name)
        for entry_point in importlib.metadata.entry_points(group=DEMO_DATA_ENTRY_POINT_GROUP)
        if entry_point.dist is not None
    }


def test_the_serve_install_carries_a_demo_data_package(tmp_path: Path) -> None:
    """The start-up writes the demo project only when an installed package announces it, and
    `make serve` installs tz-ps-http with its pypsa extra and nothing else."""
    # Act
    run = _run_serve(tmp_path, {})

    # Assert
    assert "--package tz-ps-http" in run.calls[0]
    assert "--extra pypsa" in run.calls[0]
    announced = _read_demo_data_distributions()
    assert announced, f"no installed package announces {DEMO_DATA_ENTRY_POINT_GROUP}"
    assert announced & _read_extra_requirements("tz-ps-http", "pypsa")
