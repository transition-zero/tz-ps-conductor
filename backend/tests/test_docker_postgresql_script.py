from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "scripts" / "docker-postgresql.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="docker-postgresql.sh is a bash script, run on Linux and macOS"
)

# Stands in for docker: records each call's arguments, finds only the objects named in
# FAKE_EXISTING, reports the database ready unless FAKE_NEVER_READY is set, and with
# FAKE_FORMER_CLUSTER holds the role composer and no role conductor.
_FAKE_DOCKER = f"""#!{sys.executable}
import json, os, sys
arguments = sys.argv[1:]
with open(os.environ["FAKE_CALLS"], "a", encoding="utf-8") as calls:
    calls.write(json.dumps(arguments) + "\\n")
if arguments[1:2] == ["inspect"]:
    sys.exit(0 if arguments[-1] in os.environ.get("FAKE_EXISTING", "").split(",") else 1)
if "pg_isready" in arguments:
    sys.exit(1 if os.environ.get("FAKE_NEVER_READY") else 0)
if "psql" in arguments and os.environ.get("FAKE_FORMER_CLUSTER"):
    sys.exit(0 if arguments[arguments.index("-U") + 1] == "composer" else 1)
"""


class _ScriptRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[list[str]]


def _run_script(tmp_path: Path, environment: dict[str, str], *arguments: str) -> _ScriptRun:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _write_executable(bin_dir / "docker", _FAKE_DOCKER)
    _write_executable(bin_dir / "sleep", "#!/bin/sh\n")
    calls = tmp_path / "calls"
    process = subprocess.run(
        [str(_SCRIPT), *arguments],
        env={
            "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "FAKE_CALLS": str(calls),
            "POSTGRES_DATA": str(tmp_path / "postgres"),
            **environment,
        },
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=30,
    )
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _ScriptRun(process.returncode, process.stderr, [json.loads(line) for line in lines])


def _write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def _find_call(calls: list[list[str]], *prefix: str) -> list[str]:
    return next(call for call in calls if call[: len(prefix)] == list(prefix))


def _read_option(call: list[str], option: str) -> list[str]:
    return [call[index + 1] for index, argument in enumerate(call) if argument == option]


def _read_app_config(calls: list[list[str]]) -> dict[str, dict[str, object]]:
    environment = _read_option(calls[-1], "-e")
    prefix = "TZ_PS_CONDUCTOR_CONFIG="
    document = next(entry for entry in environment if entry.startswith(prefix))
    config: dict[str, dict[str, object]] = json.loads(document.removeprefix(prefix))
    return config


def test_start_creates_the_network_and_the_database_on_a_fresh_machine(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {})

    # Assert
    assert run.returncode == 0
    assert ["network", "create", "conductor-net"] in run.calls
    database = _find_call(run.calls, "run", "-d")
    assert _read_option(database, "--name") == ["conductor-db"]
    assert _read_option(database, "--network") == ["conductor-net"]
    assert _read_option(database, "-v") == [f"{tmp_path / 'postgres'}:/var/lib/postgresql"]
    assert database[-1].startswith("postgres:18")


def test_start_keeps_the_database_folder_under_the_checkout_by_default(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"POSTGRES_DATA": ""})

    # Assert
    database = _find_call(run.calls, "run", "-d")
    assert _read_option(database, "-v") == [f"{REPOSITORY}/.context/postgres:/var/lib/postgresql"]


def test_start_reads_a_relative_database_folder_from_where_it_was_called(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {"POSTGRES_DATA": "postgres"})

    # Assert
    database = _find_call(run.calls, "run", "-d")
    assert _read_option(database, "-v") == [f"{tmp_path / 'postgres'}:/var/lib/postgresql"]


def test_start_starts_the_database_that_already_exists(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "conductor-net,conductor-db"})

    # Assert
    assert run.returncode == 0
    assert ["start", "conductor-db"] in run.calls
    assert not any(call[:2] in (["network", "create"], ["run", "-d"]) for call in run.calls)
    assert "conductor-db" in run.stderr


def test_start_builds_the_postgresql_image_after_the_database_is_ready(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {})

    # Assert
    commands = [call[0] for call in run.calls]
    assert commands.index("exec") < commands.index("build")
    build = _find_call(run.calls, "build")
    assert _read_option(build, "--build-arg") == ["DATABASE=postgresql"]
    assert build[-1] == str(REPOSITORY)


def test_start_serves_the_image_on_the_database_with_its_password(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {})

    # Assert
    app = run.calls[-1]
    assert app[0] == "run"
    assert _read_option(app, "--network") == ["conductor-net"]
    assert _read_option(app, "-p") == ["8080:8080"]
    assert "PGPASSWORD=conductor" in _read_option(app, "-e")
    storage = _read_app_config(run.calls)["storage"]
    assert storage["warehouse_kind"] == "POSTGRESQL"
    assert storage["warehouse_settings"] == {
        "url": "postgresql+asyncpg://conductor@conductor-db:5432/conductor"
    }


def test_start_gives_both_containers_the_password_the_caller_set(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"POSTGRES_PASSWORD": "other"})

    # Assert
    database = _find_call(run.calls, "run", "-d")
    assert "POSTGRES_PASSWORD=other" in _read_option(database, "-e")
    assert "PGPASSWORD=other" in _read_option(run.calls[-1], "-e")


def test_start_waits_for_the_database_over_tcp(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {})

    # Assert
    readiness = _find_call(run.calls, "exec", "conductor-db", "pg_isready")
    assert _read_option(readiness, "-h") == ["127.0.0.1"]


def test_start_stops_before_the_build_when_the_database_is_never_ready(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_NEVER_READY": "1"})

    # Assert
    assert run.returncode == 1
    assert "docker logs conductor-db" in run.stderr
    assert not any(call[0] == "build" for call in run.calls)


def test_stop_removes_the_database_and_the_network(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "conductor-net,conductor-db"}, "stop")

    # Assert
    assert run.returncode == 0
    assert ["rm", "-f", "conductor-db"] in run.calls
    assert ["network", "rm", "conductor-net"] in run.calls


def test_stop_removes_the_app_before_its_network(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "conductor-net,conductor-app"}, "stop")

    # Assert
    assert run.returncode == 0
    assert run.calls.index(["rm", "-f", "conductor-app"]) < run.calls.index(
        ["network", "rm", "conductor-net"]
    )


def test_stop_removes_nothing_that_does_not_exist(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, "stop")

    # Assert
    assert run.returncode == 0
    assert not any("rm" in call for call in run.calls)


def test_the_script_refuses_a_command_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, "restart")

    # Assert
    assert run.returncode == 64
    assert "not 'restart'" in run.stderr
    assert run.calls == []


def test_start_refuses_until_the_volume_from_before_the_rename_is_copied(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "composer-data"})

    # Assert
    assert run.returncode == 1
    assert "docker run --rm -v composer-data:/from -v conductor-data:/to" in run.stderr
    assert not any(call[0] in ("run", "build") for call in run.calls)


def test_start_says_nothing_of_the_old_volume_once_it_is_copied(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "composer-data,conductor-data"})

    # Assert
    assert "composer-data" not in run.stderr


def test_start_refuses_while_the_database_container_from_before_the_rename_exists(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "composer-db"})

    # Assert
    assert run.returncode == 1
    assert "make docker-postgresql-stop" in run.stderr
    assert not any(call[:2] == ["run", "-d"] for call in run.calls)


def test_start_gives_the_commands_that_rename_a_database_folder_from_before_the_rename(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_FORMER_CLUSTER": "1"})

    # Assert
    assert run.returncode == 1
    assert (
        "psql -v ON_ERROR_STOP=1 -1 -U conductor_rename -d postgres"
        " -c 'ALTER ROLE composer RENAME TO conductor'"
        " -c 'ALTER DATABASE composer RENAME TO conductor'"
    ) in run.stderr
    assert "-c 'DROP ROLE IF EXISTS conductor_rename' -c 'CREATE ROLE" in run.stderr
    assert "-c '\\password conductor'" in run.stderr
    assert not any(call[0] == "build" for call in run.calls)


def test_stop_removes_the_database_and_the_network_from_before_the_rename(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "composer-net,composer-db"}, "stop")

    # Assert
    assert run.returncode == 0
    assert ["rm", "-f", "composer-db"] in run.calls
    assert ["network", "rm", "composer-net"] in run.calls


def test_stop_removes_the_app_from_before_the_rename_before_its_network(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_EXISTING": "composer-net,composer-app"}, "stop")

    # Assert
    assert run.returncode == 0
    assert run.calls.index(["rm", "-f", "composer-app"]) < run.calls.index(
        ["network", "rm", "composer-net"]
    )


def test_the_rename_commands_never_print_the_password(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_FORMER_CLUSTER": "1", "POSTGRES_PASSWORD": "secret"})

    # Assert
    assert "ALTER DATABASE composer RENAME TO conductor" in run.stderr
    assert "secret" not in run.stderr
