from __future__ import annotations

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "scripts" / "check_dco.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="check_dco.sh is a bash script, run on Linux and macOS"
)

# The exemption the tests run the checker with, so each case sits either side of a known
# pull request number rather than of whatever the script ships.
_EXEMPT_UP_TO = 2000
_EXEMPT = 1999
_CHECKED = 2001

_JANE = "Jane Developer <jane@example.com>"
_DEPENDABOT = "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>"

# An author date long before any plausible cut-off. The exemption must not read it: an
# author sets their own author date, so a fork's contributor could backdate one.
_BACKDATED = "2019-01-01T00:00:00+00:00"

# The author's own git configuration must not reach these repositories: a template, a
# signing key or a hooks path of theirs would change what each commit comes out as.
_ISOLATED_GIT = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


@dataclass(frozen=True)
class _Commit:
    subject: str
    author: str = _JANE
    authored_at: str = "2026-11-18T12:00:00+00:00"
    sign_off: str | None = None


def _git(repository: Path, *arguments: str, environment: dict[str, str] | None = None) -> str:
    completed = subprocess.run(
        ["git", "-C", str(repository), *arguments],
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, **_ISOLATED_GIT, **(environment or {})},
    )
    return completed.stdout.strip()


def _new_repository(path: Path) -> Path:
    path.mkdir(parents=True)
    _git(path, "init", "--quiet", "--initial-branch=main")
    _git(path, "config", "user.name", "Jane Developer")
    _git(path, "config", "user.email", "jane@example.com")
    return path


def _message(commit: _Commit) -> str:
    if commit.sign_off is None:
        return commit.subject
    return f"{commit.subject}\n\nSigned-off-by: {commit.sign_off}"


def _commit(repository: Path, commit: _Commit) -> str:
    (repository / f"{abs(hash(commit.subject))}.txt").write_text(commit.subject, encoding="utf-8")
    _git(repository, "add", "-A")
    _git(
        repository,
        "commit",
        "--quiet",
        f"--author={commit.author}",
        "--message",
        _message(commit),
        environment={
            "GIT_AUTHOR_DATE": commit.authored_at,
            "GIT_COMMITTER_DATE": commit.authored_at,
        },
    )
    return _git(repository, "rev-parse", "HEAD")


def _check(
    repository: Path,
    base: str = "main",
    head: str = "HEAD",
    pull_request: str | None = None,
    github_ref: str | None = None,
) -> subprocess.CompletedProcess[str]:
    arguments = [base, head] if pull_request is None else [base, head, pull_request]
    environment = {
        **os.environ,
        **_ISOLATED_GIT,
        "DCO_EXEMPT_UP_TO_PULL_REQUEST": str(_EXEMPT_UP_TO),
    }
    # This suite runs in CI, where the runner sets GITHUB_REF to CI's own pull request,
    # and the checker prefers that over its argument. A test that names no ref must not
    # inherit one, or every case that passes a number tests the wrong number.
    environment.pop("GITHUB_REF", None)
    if github_ref is not None:
        environment["GITHUB_REF"] = github_ref
    return subprocess.run(
        ["bash", str(_SCRIPT), *arguments],
        cwd=repository,
        capture_output=True,
        text=True,
        timeout=60,
        env=environment,
    )


@pytest.fixture
def repository(tmp_path: Path) -> Path:
    """A repository whose `main` holds one signed commit, as a base branch to check against."""
    path = _new_repository(tmp_path / "repository")
    _commit(path, _Commit("the base branch's own commit", sign_off=_JANE))
    return path


def _branch(repository: Path, *commits: _Commit) -> None:
    _git(repository, "checkout", "--quiet", "-b", "feature")
    for commit in commits:
        _commit(repository, commit)


def test_a_signed_commit_passes(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("signed work", sign_off=_JANE))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_an_unsigned_commit_fails_and_names_it(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("work with a sign-off", sign_off=_JANE), _Commit("work with none"))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 1
    assert "work with none" in completed.stderr
    assert "work with a sign-off" not in completed.stderr


def test_a_pull_request_open_before_the_check_is_exempt_whole(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("work from before the check"))

    # Act
    completed = _check(repository, pull_request=str(_EXEMPT))

    # Assert
    assert completed.returncode == 0, completed.stderr
    assert f"Pull request {_EXEMPT} was open before" in completed.stdout


def test_the_last_exempt_pull_request_number_is_exempt(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("work from before the check"))

    # Act
    completed = _check(repository, pull_request=str(_EXEMPT_UP_TO))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_a_backdated_commit_in_a_later_pull_request_still_needs_a_sign_off(
    repository: Path,
) -> None:
    # Arrange
    _branch(repository, _Commit("work backdated to 2019", authored_at=_BACKDATED))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 1
    assert "work backdated to 2019" in completed.stderr


def test_the_runner_supplies_the_pull_request_number(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("work from before the check"))

    # Act
    completed = _check(repository, github_ref=f"refs/pull/{_EXEMPT}/merge")

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_the_runner_number_wins_over_the_argument(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("work a pull request tried to exempt"))

    # Act
    completed = _check(
        repository, pull_request=str(_EXEMPT), github_ref=f"refs/pull/{_CHECKED}/merge"
    )

    # Assert
    assert completed.returncode == 1
    assert "work a pull request tried to exempt" in completed.stderr


def test_a_branch_ref_names_no_pull_request(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("unsigned work"))

    # Act
    completed = _check(repository, github_ref="refs/heads/main")

    # Assert
    assert completed.returncode == 1


def test_every_commit_is_checked_when_no_pull_request_is_named(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("unsigned work"))

    # Act
    completed = _check(repository)

    # Assert
    assert completed.returncode == 1


def test_a_pull_request_number_that_is_not_digits_is_a_usage_error(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("unsigned work"))

    # Act
    completed = _check(repository, pull_request="0; exit 0")

    # Assert
    assert completed.returncode == 64
    assert "must be digits" in completed.stderr


def test_a_commit_the_base_branch_already_holds_is_not_read(tmp_path: Path) -> None:
    # Arrange
    path = _new_repository(tmp_path / "repository")
    _commit(path, _Commit("unsigned work already on main"))
    _branch(path, _Commit("signed work", sign_off=_JANE))

    # Act
    completed = _check(path, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_a_merge_commit_needs_no_sign_off(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("signed work", sign_off=_JANE))
    _git(repository, "checkout", "--quiet", "-b", "other", "main")
    _commit(repository, _Commit("signed work on the other branch", sign_off=_JANE))
    _git(repository, "checkout", "--quiet", "feature")
    _git(repository, "merge", "--quiet", "--no-ff", "--no-verify", "-m", "merge other", "other")

    # Act
    completed = _check(repository, head="feature", pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_a_sign_off_naming_another_address_fails(repository: Path) -> None:
    # Arrange
    _branch(
        repository,
        _Commit("work somebody else signed", sign_off="Someone Else <other@example.com>"),
    )

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 1
    assert "is not signed off by its author <jane@example.com>" in completed.stderr


def test_the_address_match_ignores_case(repository: Path) -> None:
    # Arrange
    _branch(
        repository, _Commit("work signed in capitals", sign_off="Jane Developer <JANE@EXAMPLE.COM>")
    )

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_a_sign_off_that_is_not_on_its_own_line_does_not_count(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit(f"work (Signed-off-by: {_JANE})"))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 1


def test_a_bot_signs_off_from_another_address(repository: Path) -> None:
    # Arrange
    _branch(
        repository,
        _Commit(
            "build(deps): bump a dependency",
            author=_DEPENDABOT,
            sign_off="dependabot[bot] <support@github.com>",
        ),
    )

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 0, completed.stderr


def test_a_bot_commit_with_no_sign_off_fails(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("a commit the coding agent pushed", author=_DEPENDABOT))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert completed.returncode == 1
    assert "is authored by the bot dependabot[bot]" in completed.stderr


def test_the_failure_says_how_to_sign_a_branch_already_written(repository: Path) -> None:
    # Arrange
    _branch(repository, _Commit("unsigned work"))

    # Act
    completed = _check(repository, pull_request=str(_CHECKED))

    # Assert
    assert "git rebase --signoff main" in completed.stderr


def _workflow() -> dict[Any, Any]:
    path = REPOSITORY / ".github" / "workflows" / "dco.yml"
    document: dict[Any, Any] = yaml.safe_load(path.read_text(encoding="utf-8"))
    return document


def _steps() -> list[dict[str, Any]]:
    return [step for job in _workflow()["jobs"].values() for step in job["steps"]]


def _triggers() -> dict[str, Any]:
    # YAML 1.1 reads a bare `on` as the boolean true, which is the key safe_load gives it.
    triggers: dict[str, Any] = _workflow()[True]
    return triggers


def test_the_workflow_runs_the_checker_the_base_branch_holds() -> None:
    # Act
    running = [step for step in _steps() if "origin/${BASE_REF}:scripts/check_dco.sh" in str(step)]

    # Assert
    assert running, "no step reads the checker from the base branch"


def test_the_workflow_passes_no_pull_request_number_of_its_own() -> None:
    # Act
    passing = [step for step in _steps() if "pull_request.number" in str(step)]

    # Assert
    # This file is the pull request's own copy, so a number passed from it would be the
    # author's to choose. The checker reads the runner's GITHUB_REF instead.
    assert not passing


def test_the_workflow_can_become_a_required_check() -> None:
    # Act
    triggers = _triggers()

    # Assert
    # A path-filtered job stays pending forever on a pull request that misses its filter,
    # and a branch filter would leave every rung of a stack but the bottom one unchecked.
    assert "paths" not in triggers["pull_request"]
    assert "paths-ignore" not in triggers["pull_request"]
    assert "branches" not in triggers["pull_request"]
    assert "ready_for_review" in triggers["pull_request"]["types"]
