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
from tz_ps_testing.paths import REPOSITORY

from tz_ps_composer.logging_config import LoggingConfig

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
# arguments, one line per call, and fails the command named in FAKE_FAILS.
_FAKE_SCRIPT = """#!/bin/sh
echo "$$ ${0##*/} $*" >> "$FAKE_CALLS"
[ -z "$FAKE_FAILS" ] || [ "$1" != "$FAKE_FAILS" ]
"""


def _read_deploy_config(database: str = "git") -> dict[str, object]:
    path = _DEPLOY / f"config.{database}.json"
    document: dict[str, object] = json.loads(path.read_text(encoding="utf-8"))
    return document


@pytest.mark.parametrize("database", _DATABASES)
def test_the_image_config_names_only_keys_a_package_claims(database: str) -> None:
    # Arrange
    claimed = {StorageConfig.key, HttpServerConfig.key, LoggingConfig.key}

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
    """The main image's instructions as Docker reads them: the last stage's, after those of
    each stage it is built from, each continued line joined."""
    return _read_target_instructions("")


def _read_target_instructions(target: str) -> list[str]:
    stages = _list_stages()
    base, instructions = stages[target]
    while base in stages:
        base, inherited = stages[base]
        instructions = inherited + instructions
    joined = "\n".join(instructions).replace("\\\n", " ")
    return [line.strip() for line in joined.splitlines()]


def test_the_image_takes_its_database_as_a_build_argument_that_defaults_to_git() -> None:
    # Act
    instructions = _read_runtime_instructions()

    # Assert
    assert "ARG DATABASE=git" in instructions
    assert any(
        line.startswith("ENV TZ_PS_COMPOSER_CONFIG=/app/deploy/config.${DATABASE}.json")
        for line in instructions
    )


class _CommandRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[str]


def _run_instruction(marker: str, database: str, tmp_path: Path, target: str = "") -> _CommandRun:
    """Runs the one RUN of ``target``'s image that holds ``marker``, the main image's by
    default, with stand-ins for every program that would change the machine."""
    [command] = [
        line.removeprefix("RUN ")
        for line in _read_target_instructions(target)
        if line.startswith("RUN ") and marker in line
    ]
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for program in ("apt-get", "git", "pip", "python", "rm", "uv"):
        fake = bin_dir / program
        fake.write_text('#!/bin/sh\necho "${0##*/} $*" >> "$FAKE_CALLS"\n', encoding="utf-8")
        fake.chmod(0o755)
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "tz_ps_composer-1.0.0-py3-none-any.whl").touch()
    calls = tmp_path / "calls"
    process = subprocess.run(
        [
            "sh",
            "-c",
            command.replace("/tmp/dist", str(dist)).replace("/app/backend", str(tmp_path)),
        ],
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


@_POSIX_ONLY
@pytest.mark.parametrize("database", _DATABASES)
def test_the_sienna_image_installs_the_extra_of_its_database(database: str, tmp_path: Path) -> None:
    # Act
    run = _run_instruction("uv sync", database, tmp_path, target="sienna")

    # Assert
    assert run.returncode == 0
    [sync] = [call for call in run.calls if call.startswith("uv sync")]
    assert f"--extra {database} " in f"{sync} "


def test_the_sienna_stage_takes_the_database_build_argument_itself() -> None:
    """A build argument does not reach a stage that does not declare it, so the sync would
    name an empty extra."""
    # Act
    _, sienna = _list_stages()["sienna"]

    # Assert
    assert "ARG DATABASE=git" in sienna


@_POSIX_ONLY
@pytest.mark.parametrize(("database", "is_installed"), [("git", False), ("postgresql", True)])
def test_only_the_postgresql_sienna_image_installs_the_duckdb_postgres_extension(
    database: str, is_installed: bool, tmp_path: Path
) -> None:
    # Act
    run = _run_instruction("INSTALL postgres", database, tmp_path, target="sienna")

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


# Built images are named by these variables, which the sienna-runtime workflow's image leg
# sets after it builds both targets. Elsewhere the tests that run an image skip.
_MAIN_IMAGE_VARIABLE = "TZ_PS_COMPOSER_IMAGE"
_SIENNA_IMAGE_VARIABLE = "TZ_PS_COMPOSER_SIENNA_IMAGE"
_PROBE = Path(__file__).resolve().parent / "support" / "sienna_image_probe.py"
_C_SYS5 = Path(__file__).resolve().parent / "fixtures" / "sienna"
# Decision 42's cold-start bound: the start-up allowance's default. A solve also compiles
# after `solving`, inside its time limit and the 30 s grace.
_SOLVING_BOUND_SECONDS = 300.0
_EXIT_BOUND_SECONDS = 360.0
_IMAGE_TIMEOUT_SECONDS = 600.0


def _list_stages() -> dict[str, tuple[str, list[str]]]:
    """Each stage by name, the last unnamed, with the image it is built from and its
    instructions."""
    stages: dict[str, tuple[str, list[str]]] = {}
    lines = (REPOSITORY / "Dockerfile").read_text(encoding="utf-8").splitlines()
    name = ""
    for line in lines:
        if line.startswith("FROM "):
            parts = line.split()
            name = parts[3] if len(parts) > 3 and parts[2] == "AS" else ""
            stages[name] = (parts[1], [])
        elif name in stages:
            stages[name][1].append(line.strip())
    return stages


def test_a_build_with_no_target_builds_the_main_image() -> None:
    # Act
    lines = (REPOSITORY / "Dockerfile").read_text(encoding="utf-8").splitlines()
    last = [line for line in lines if line.startswith("FROM ")][-1]

    # Assert
    assert " AS " not in last
    assert "sienna" not in last


def test_the_sienna_target_copies_julia_and_the_depot_from_the_pinned_runtime_image() -> None:
    # Arrange
    from tz_ps_solver_sienna.pins import read_pins

    text = (REPOSITORY / "Dockerfile").read_text(encoding="utf-8")
    stages = _list_stages()

    # Act
    default = next(
        line.split("=", 1)[1]
        for line in text.splitlines()
        if line.startswith("ARG SIENNA_RUNTIME=")
    )
    _, sienna = stages["sienna"]

    # Assert
    assert default == read_pins().reference
    assert stages["sienna-runtime"][0] == "${SIENNA_RUNTIME}"
    assert not {"sienna-instantiate", "sienna-sysimage"} & set(stages)
    copied = " ".join(line for line in sienna if line.startswith("COPY --from=sienna-runtime"))
    for part in ("/usr/local/julia", "/opt/sienna/depot"):
        assert part in copied


def _require_image(variable: str) -> str:
    image = os.environ.get(variable)
    if not image:
        pytest.skip(f"{variable} names no built image; the sienna-runtime workflow sets it")
    return image


def _probe(image: str, *arguments: str) -> dict[str, object]:
    completed = subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--entrypoint",
            "python",
            "-v",
            f"{_PROBE.parent}:/probe:ro",
            "-v",
            f"{_C_SYS5}:/fixtures:ro",
            image,
            "/probe/sienna_image_probe.py",
            *arguments,
        ],
        capture_output=True,
        text=True,
        timeout=_IMAGE_TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    report: dict[str, object] = json.loads(completed.stdout.splitlines()[-1])
    return report


def test_the_sienna_image_holds_a_julia_with_the_runtime_project_instantiated() -> None:
    # Arrange
    image = _require_image(_SIENNA_IMAGE_VARIABLE)

    # Act
    report = _probe(image, "runtime")

    # Assert
    assert report["is_provisioned"] is True
    assert report["julia"] == "/usr/local/julia/bin/julia"


def test_the_main_image_holds_no_sienna_package_or_julia() -> None:
    # Arrange
    image = _require_image(_MAIN_IMAGE_VARIABLE)

    # Act
    report = _probe(image, "packages")

    # Assert
    assert report == {"sienna_packages": [], "julia_on_path": None, "julia_directories": []}


def test_the_sienna_image_reaches_the_solving_phase_within_the_cold_start_bound() -> None:
    # Arrange
    image = _require_image(_SIENNA_IMAGE_VARIABLE)

    # Act
    report = _probe(image, "cold-start", "/fixtures/c_sys5.json", "/tmp/run")

    # Assert
    assert report["exit_code"] == 0, report
    print(f"cold start of the -sienna image: {report}")
    phases = report["phases"]
    assert isinstance(phases, dict)
    assert phases["solving"] < _SOLVING_BOUND_SECONDS, report
    exit_seconds = report["exit_seconds"]
    assert isinstance(exit_seconds, float)
    assert exit_seconds < _EXIT_BOUND_SECONDS, report


def test_the_sienna_image_solves_c_sys5_under_the_memory_limit_julia_inherits() -> None:
    # Arrange
    image = _require_image(_SIENNA_IMAGE_VARIABLE)

    # Act
    report = _probe(image, "limited-solve", "/fixtures/c_sys5.json", "/tmp/run")

    # Assert
    print(f"solve under the inherited memory limit in the -sienna image: {report}")
    assert report["exit_code"] == 0, report
    assert report["status"] == "OPTIMAL", report
