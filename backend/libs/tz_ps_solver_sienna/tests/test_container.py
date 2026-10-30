from __future__ import annotations

import os
import sys
from collections.abc import Sequence
from pathlib import Path

import pytest
from tz_ps_ports import ProvisioningError
from tz_ps_solver_sienna.container import (
    MOUNT,
    ContainerOwner,
    ContainerRuntime,
    discard_containers,
    find_container_problem,
    is_oom_killed,
)
from tz_ps_solver_sienna.pins import Pins
from tz_ps_solver_sienna.provisioning import find_container_cli

_PINS = Pins("ghcr.io/example/sienna-runtime", "sha256:" + "1" * 64)
_FOUR_GIB = 4 * 1024**3
_OWNER = ContainerOwner(host="laptop", spill_directory="/data/solve-spill")


class _Runner:
    """Answers each command by the first word after the CLI, and records every command."""

    def __init__(self, answers: dict[str, str | None] | None = None) -> None:
        self.commands: list[list[str]] = []
        self._answers = answers or {}

    def run(self, command: Sequence[str]) -> None:
        self.read_output(command)

    def read_output(self, command: Sequence[str]) -> str:
        self.commands.append(list(command))
        answer = self._answers.get(command[1], "")
        if answer is None:
            raise ProvisioningError(f"{' '.join(command)} exited with code 1")
        return answer


def _put_on_path(directory: Path, *names: str) -> str:
    directory.mkdir(exist_ok=True)
    for name in names:
        executable = directory / (f"{name}.bat" if sys.platform == "win32" else name)
        executable.write_text("", encoding="utf-8")
        executable.chmod(0o755)
    return str(directory)


def test_docker_is_found_before_podman(tmp_path: Path) -> None:
    path = _put_on_path(tmp_path / "bin", "docker", "podman")

    found = find_container_cli(path)

    assert found is not None and Path(found).stem == "docker"


def test_podman_is_found_when_docker_is_not(tmp_path: Path) -> None:
    path = _put_on_path(tmp_path / "bin", "podman")

    found = find_container_cli(path)

    assert found is not None and Path(found).stem == "podman"


def test_a_configured_cli_overrides_the_search(tmp_path: Path) -> None:
    path = _put_on_path(tmp_path / "bin", "docker", "nerdctl")

    found = find_container_cli(path, "nerdctl")

    assert found is not None and Path(found).stem == "nerdctl"


def test_a_configured_cli_that_is_not_on_the_path_is_not_found(tmp_path: Path) -> None:
    path = _put_on_path(tmp_path / "bin", "docker")

    assert find_container_cli(path, "podman") is None


def test_with_no_cli_the_problem_names_the_container_runtimes_to_install() -> None:
    problem = find_container_problem(None, _PINS, _Runner())

    assert problem is not None
    assert "install Docker Desktop or Podman" in problem
    assert "tz-ps-composer provision sienna" in problem


def test_a_cli_whose_daemon_does_not_answer_names_how_to_start_it() -> None:
    problem = find_container_problem("docker", _PINS, _Runner({"version": None}))

    assert problem is not None
    assert "start Docker Desktop, or run `podman machine start`" in problem


def test_a_cli_without_the_pinned_image_names_the_provision_command() -> None:
    runner = _Runner({"image": None})

    problem = find_container_problem("docker", _PINS, runner)

    assert problem is not None
    assert "tz-ps-composer provision sienna" in problem
    assert runner.commands[-1][:3] == ["docker", "image", "inspect"]


def test_a_cli_that_holds_the_pinned_image_has_no_problem() -> None:
    runner = _Runner({"image": f'["{_PINS.reference}"]'})

    assert find_container_problem("docker", _PINS, runner) is None


def _runtime(cli: str = "/usr/bin/docker") -> ContainerRuntime:
    return ContainerRuntime(cli, _PINS, _FOUR_GIB, _OWNER, _Runner())


def test_the_container_runs_the_runtime_on_the_mounted_run_directory(tmp_path: Path) -> None:
    # Act
    command = _runtime().build_command(tmp_path, name="tz-ps-sienna-run-1-abc", solve_id="run-1")

    # Assert
    image = command.index(_PINS.reference)
    assert command[:2] == ["/usr/bin/docker", "run"]
    assert f"--volume={tmp_path}:{MOUNT}" in command[:image]
    assert f"--workdir={MOUNT}" in command[:image]
    assert command[image + 1 :] == [
        "julia",
        "--startup-file=no",
        "--project=/app/backend/runtimes/sienna",
        "--compiled-modules=existing",
        "--pkgimages=existing",
        f"--heap-size-hint={_FOUR_GIB}",
        "/app/backend/runtimes/sienna/solve.jl",
        str(MOUNT),
    ]


def test_the_container_is_named_limited_and_never_pulled(tmp_path: Path) -> None:
    # Act
    command = _runtime().build_command(tmp_path, name="tz-ps-sienna-run-1-abc", solve_id="run-1")

    # Assert
    options = command[: command.index(_PINS.reference)]
    assert "--name=tz-ps-sienna-run-1-abc" in options
    assert "--init" in options
    assert "--pull=never" in options
    assert f"--memory={_FOUR_GIB}" in options
    assert f"--memory-swap={_FOUR_GIB}" in options
    assert "--rm" not in options


def test_the_container_carries_the_labels_the_sweep_finds_it_by(tmp_path: Path) -> None:
    # Act
    command = _runtime().build_command(tmp_path, name="tz-ps-sienna-run-1-abc", solve_id="run-1")

    # Assert
    assert {
        "--label=tz-ps-composer.runtime=sienna",
        "--label=tz-ps-composer.host=laptop",
        "--label=tz-ps-composer.spill-directory=/data/solve-spill",
        "--label=tz-ps-composer.solve-id=run-1",
    } <= set(command)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no user ids to map")
def test_docker_runs_the_container_as_this_user(tmp_path: Path) -> None:
    command = _runtime("/usr/bin/docker").build_command(tmp_path, name="n", solve_id="run-1")

    assert f"--user={os.getuid()}:{os.getgid()}" in command


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no user ids to map")
def test_podman_maps_this_user_into_the_container(tmp_path: Path) -> None:
    command = _runtime("/usr/bin/podman").build_command(tmp_path, name="n", solve_id="run-1")

    assert "--userns=keep-id" in command
    assert not any(option.startswith("--user=") for option in command)


def test_a_name_is_built_from_the_solve_and_the_attempt(tmp_path: Path) -> None:
    name = _runtime().build_name("run/1 é", tmp_path / "0123abcd")

    assert name == "tz-ps-sienna-run-1---0123abcd"


def test_discarding_stops_then_removes_every_container_the_filters_find() -> None:
    # Arrange
    runner = _Runner({"ps": "aaa\nbbb\n"})

    # Act
    discard_containers("docker", _OWNER.build_filters("run-1"), 30.0, runner)

    # Assert
    assert runner.commands == [
        [
            "docker",
            "ps",
            "--all",
            "--quiet",
            "--filter=label=tz-ps-composer.runtime=sienna",
            "--filter=label=tz-ps-composer.host=laptop",
            "--filter=label=tz-ps-composer.spill-directory=/data/solve-spill",
            "--filter=label=tz-ps-composer.solve-id=run-1",
        ],
        ["docker", "stop", "--time=30", "aaa", "bbb"],
        ["docker", "rm", "--force", "aaa", "bbb"],
    ]


def test_the_sweep_finds_every_solve_of_this_owner() -> None:
    filters = _OWNER.build_filters(None)

    assert not any("solve-id" in entry for entry in filters)


def test_discarding_when_nothing_is_found_stops_nothing() -> None:
    runner = _Runner({"ps": ""})

    discard_containers("docker", _OWNER.build_filters(None), 30.0, runner)

    assert [command[1] for command in runner.commands] == ["ps"]


def test_discarding_does_not_raise_when_the_cli_fails() -> None:
    discard_containers("docker", _OWNER.build_filters(None), 30.0, _Runner({"ps": None}))


@pytest.mark.parametrize(("answer", "expected"), [("true", True), ("false", False), (None, False)])
def test_an_oom_kill_is_read_from_the_container_state(answer: str | None, expected: bool) -> None:
    runner = _Runner({"inspect": answer})

    assert is_oom_killed("docker", "tz-ps-sienna-run-1-abc", runner) is expected
