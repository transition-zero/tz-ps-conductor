from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "scripts" / "install_git_hooks.sh"
_SETTINGS = REPOSITORY / ".claude" / "settings.json"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32",
    reason="install_git_hooks.sh is a bash script, run on Linux and macOS",
)

# Stands in for both pre-commit and uv: records the program and its arguments, one line
# per call.
_FAKE_COMMAND = '#!/bin/sh\necho "$0 $*" >> "$FAKE_CALLS"\n'

# A pre-commit that cannot install: records the call as the fake above does, then fails.
_FAILING_COMMAND = (
    '#!/bin/sh\necho "$0 $*" >> "$FAKE_CALLS"\necho "broken environment" >&2\nexit 1\n'
)

_ISOLATED_GIT = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


class _ScriptRun(NamedTuple):
    returncode: int
    stdout: str
    stderr: str
    calls: list[str]


def _git(repository: Path, *arguments: str) -> None:
    subprocess.run(
        ["git", "-C", str(repository), *arguments],
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, **_ISOLATED_GIT},
    )


def _write_executable(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def _new_checkout(path: Path) -> Path:
    """A checkout shaped like this repository: a pre-commit config and a `backend/`."""
    path.mkdir(parents=True)
    _git(path, "init", "--quiet")
    (path / ".pre-commit-config.yaml").write_text("repos: []\n", encoding="utf-8")
    (path / "backend").mkdir()
    return path


def _install_pre_commit(checkout: Path) -> None:
    _write_executable(checkout / "backend" / ".venv" / "bin" / "pre-commit", _FAKE_COMMAND)


def _write_hooks(hooks_path: Path, *names: str) -> None:
    hooks_path.mkdir(parents=True, exist_ok=True)
    for name in names:
        _write_executable(hooks_path / name, "#!/bin/sh\n")


def _write_global_hooks_path(tmp_path: Path, hooks_path: Path) -> Path:
    """A git config file to pass as GIT_CONFIG_GLOBAL, as a developer's own config is."""
    configuration = tmp_path / "gitconfig"
    configuration.write_text(f"[core]\n\thooksPath = {hooks_path}\n", encoding="utf-8")
    return configuration


def _run(
    working_directory: Path,
    tmp_path: Path,
    *,
    with_uv: bool = False,
    global_config: Path | None = None,
) -> _ScriptRun:
    calls = tmp_path / "calls"
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir(exist_ok=True)
    if with_uv:
        _write_executable(fake_bin / "uv", _FAKE_COMMAND)
    git_configuration = dict(_ISOLATED_GIT)
    if global_config is not None:
        git_configuration["GIT_CONFIG_GLOBAL"] = str(global_config)
    completed = subprocess.run(
        ["bash", str(_SCRIPT)],
        cwd=working_directory,
        capture_output=True,
        text=True,
        timeout=30,
        env={
            "PATH": os.pathsep.join([str(fake_bin), "/usr/bin", "/bin"]),
            "FAKE_CALLS": str(calls),
            **git_configuration,
        },
    )
    recorded = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _ScriptRun(completed.returncode, completed.stdout, completed.stderr, recorded)


def test_it_installs_nothing_when_both_hooks_are_there(tmp_path: Path) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _install_pre_commit(checkout)
    _write_hooks(checkout / ".git" / "hooks", "pre-commit", "prepare-commit-msg")

    # Act
    run = _run(checkout, tmp_path)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.calls == []


def test_it_installs_when_the_sign_off_hook_type_is_missing(tmp_path: Path) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _install_pre_commit(checkout)
    _write_hooks(checkout / ".git" / "hooks", "pre-commit")

    # Act
    run = _run(checkout, tmp_path)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.calls == [
        f"{checkout}/backend/.venv/bin/pre-commit install "
        f"--config {checkout}/.pre-commit-config.yaml "
        f"--hook-type pre-commit --hook-type prepare-commit-msg"
    ]


def test_it_installs_from_the_main_checkout_when_it_runs_in_a_worktree(tmp_path: Path) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _install_pre_commit(checkout)
    (checkout / "a.txt").write_text("a\n", encoding="utf-8")
    _git(checkout, "add", "-A")
    _git(
        checkout, "-c", "user.name=Jane", "-c", "user.email=jane@example.com", "commit", "-qm", "a"
    )
    worktree = tmp_path / "worktree"
    _git(checkout, "worktree", "add", "--quiet", "--detach", str(worktree))

    # Act
    run = _run(worktree, tmp_path)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.calls == [
        f"{checkout}/backend/.venv/bin/pre-commit install "
        f"--config {checkout}/.pre-commit-config.yaml "
        f"--hook-type pre-commit --hook-type prepare-commit-msg"
    ]


def test_it_reads_the_hooks_path_the_repository_configures(tmp_path: Path) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _install_pre_commit(checkout)
    elsewhere = tmp_path / "elsewhere"
    _write_hooks(elsewhere, "pre-commit", "prepare-commit-msg")
    _git(checkout, "config", "core.hooksPath", str(elsewhere))

    # Act
    run = _run(checkout, tmp_path)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.calls == []


def test_it_says_what_to_do_when_a_global_hooks_path_sends_the_hooks_elsewhere(
    tmp_path: Path,
) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _install_pre_commit(checkout)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    global_config = _write_global_hooks_path(tmp_path, elsewhere)

    # Act
    run = _run(checkout, tmp_path, global_config=global_config)

    # Assert
    # pre-commit refuses to install while core.hooksPath is set and exits 1, and a session
    # of anyone who configures one globally starts by running this script.
    assert run.returncode == 0, run.stderr
    assert run.calls == []
    assert str(elsewhere) in run.stderr
    # The setting is global here, and `git config --unset` writes the local file, so the
    # message has to name the scope rather than a command that silently changes nothing.
    assert "git config --show-origin --get core.hooksPath" in run.stderr
    assert "git config --global --unset-all core.hooksPath" in run.stderr


def test_it_reaches_pre_commit_through_uv_when_the_checkout_has_no_environment(
    tmp_path: Path,
) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")

    # Act
    run = _run(checkout, tmp_path, with_uv=True)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.calls == [
        f"{tmp_path}/fake-bin/uv run --project {checkout}/backend pre-commit install "
        f"--config {checkout}/.pre-commit-config.yaml "
        f"--hook-type pre-commit --hook-type prepare-commit-msg"
    ]


def test_it_says_what_to_run_when_it_can_reach_no_pre_commit(tmp_path: Path) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")

    # Act
    run = _run(checkout, tmp_path)

    # Assert
    assert run.returncode == 0
    assert "make -C backend install" in run.stderr
    assert run.calls == []


def test_an_install_that_fails_says_what_to_run_and_does_not_fail_the_session(
    tmp_path: Path,
) -> None:
    # Arrange
    checkout = _new_checkout(tmp_path / "checkout")
    _write_executable(checkout / "backend" / ".venv" / "bin" / "pre-commit", _FAILING_COMMAND)

    # Act
    run = _run(checkout, tmp_path)

    # Assert
    # A session start runs this script, and an environment pre-commit cannot prepare must
    # not make that session start with a failure.
    assert run.returncode == 0, run.stderr
    assert "make -C backend install" in run.stderr
    assert len(run.calls) == 1


def test_a_claude_session_installs_the_git_hooks() -> None:
    # Act
    hooks = json.loads(_SETTINGS.read_text(encoding="utf-8"))["hooks"]["SessionStart"]

    # Assert
    commands = [command["command"] for entry in hooks for command in entry["hooks"]]
    assert commands == ['"$CLAUDE_PROJECT_DIR/scripts/install_git_hooks.sh"']


def test_the_shared_claude_settings_load_no_plugin() -> None:
    # Act
    settings = json.loads(_SETTINGS.read_text(encoding="utf-8"))

    # Assert
    # An outside contributor cannot load the private plugin repository, so a maintainer
    # enables it in their own settings instead, as CONTRIBUTING.md says.
    assert "extraKnownMarketplaces" not in settings
    assert "enabledPlugins" not in settings
