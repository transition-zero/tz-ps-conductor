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

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.seed import DEMO_DATA_ENTRY_POINT_GROUP

_SERVE = BACKEND / "scripts" / "serve.sh"
_CHECKOUT_ROOT = BACKEND.parent / ".context" / "tz_ps_conductor"
_WAREHOUSE_URL = "postgresql+asyncpg://composer@db-host/composer"
_FAKE_INDEX = "https://index.invalid/simple/"
_RESTORE_LOCKED_HIGHS = " --reinstall-package highspy --reinstall-package highspy-extras"
_EXTRA_MARKER = re.compile(r"""extra\s*==\s*["']([^"']+)["']""")

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="serve.sh is a bash script, run on Linux and macOS"
)

# Stands in for uv: records each call's arguments and the config it would serve with.
_FAKE_UV = """#!/bin/sh
echo "$*" >> "$FAKE_CALLS"
echo "$TZ_PS_CONDUCTOR_CONFIG" > "$FAKE_CONFIG"
echo "$UV_PROJECT_ENVIRONMENT" > "$FAKE_ENVIRONMENT"
"""


class _ServeRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[str]
    config: dict[str, dict[str, object]] | None
    environment: str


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
            "FAKE_ENVIRONMENT": str(tmp_path / "environment"),
            "UV_PROJECT_ENVIRONMENT": str(_venv(tmp_path)),
            **environment,
        },
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
    )
    written = config.read_text(encoding="utf-8").strip() if config.exists() else ""
    served = json.loads(written) if written else None
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    used = tmp_path / "environment"
    environment_used = used.read_text(encoding="utf-8").strip() if used.exists() else ""
    return _ServeRun(process.returncode, process.stderr, lines, served, environment_used)


def test_serve_installs_the_git_database_by_default(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {})

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra git"
    assert run.calls[-1] == f"run --no-sync tz-ps-http --root {_CHECKOUT_ROOT}"


def test_serve_installs_postgresql_alone_and_serves_the_named_database(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"DATABASE": "postgresql", "WAREHOUSE_URL": _WAREHOUSE_URL})

    # Assert
    assert run.returncode == 0
    assert run.calls[0] == "sync --package tz-ps-http --no-dev --extra pypsa --extra postgresql"
    assert run.calls[-1] == (
        f"run --no-sync tz-ps-http --root {_CHECKOUT_ROOT} --warehouse-url {_WAREHOUSE_URL}"
    )


def test_serve_installs_calliope_when_asked(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"CALLIOPE": "1"})

    # Assert
    assert run.returncode == 0
    assert (
        run.calls[0]
        == "sync --package tz-ps-http --no-dev --extra pypsa --extra git --extra calliope"
    )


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
    assert run.calls[-1] == f"run --no-sync tz-ps-http --root {_CHECKOUT_ROOT}"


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
    run = _run_serve(tmp_path, {"TZ_HIGHSPY": "1", "TZ_HIGHSPY_INDEX": _FAKE_INDEX})

    # Assert
    assert run.returncode == 0
    assert "--reinstall-package highspy" not in run.calls[0]


def test_serve_installs_the_private_solver_after_the_sync(tmp_path: Path) -> None:
    # Act
    run = _run_serve(tmp_path, {"TZ_HIGHSPY": "1", "TZ_HIGHSPY_INDEX": _FAKE_INDEX})

    # Assert
    assert run.returncode == 0
    assert run.calls[0].startswith("sync ")
    install = run.calls[1]
    tokens = install.split()
    assert install.startswith("pip install ")
    assert "--no-deps" in tokens
    assert f"--python {_venv(tmp_path)}" in install
    assert tokens[tokens.index("--default-index") + 1] == _FAKE_INDEX
    assert "tz-highspy" in tokens
    assert "tz-highspy-extras" in tokens
    assert not any("==" in part for part in tokens)
    assert run.calls[-1] == f"run --no-sync tz-ps-http --root {_CHECKOUT_ROOT}"


@pytest.mark.parametrize("index", [None, ""])
def test_serve_refuses_the_private_solver_with_no_index(tmp_path: Path, index: str | None) -> None:
    # Arrange
    environment = {"TZ_HIGHSPY": "1"}
    if index is not None:
        environment["TZ_HIGHSPY_INDEX"] = index

    # Act
    run = _run_serve(tmp_path, environment)

    # Assert
    assert run.returncode == 64
    assert "TZ_HIGHSPY=1 needs TZ_HIGHSPY_INDEX" in run.stderr
    assert run.calls == []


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


def test_serve_syncs_into_its_own_environment_and_leaves_the_shared_one_alone(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_serve(tmp_path, {"UV_PROJECT_ENVIRONMENT": ""})

    # Assert
    assert run.returncode == 0
    assert run.environment == ".venv-serve"
