from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "scripts" / "sign_off_commit_message.sh"
_CONFIG = REPOSITORY / ".pre-commit-config.yaml"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32",
    reason="sign_off_commit_message.sh is a bash script, run on Linux and macOS",
)

_SIGN_OFF = "Signed-off-by: Jane Developer <jane@example.com>"

# The author's own git configuration must not reach this repository: a trailer setting of
# theirs would change where the trailer goes.
_ISOLATED_GIT = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


def _git(repository: Path, *arguments: str) -> None:
    subprocess.run(
        ["git", "-C", str(repository), *arguments],
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, **_ISOLATED_GIT},
    )


@pytest.fixture
def message_file(tmp_path: Path) -> Path:
    """A commit message file in a repository that `git var` can read an author from."""
    repository = tmp_path / "repository"
    repository.mkdir()
    _git(repository, "init", "--quiet")
    _git(repository, "config", "user.name", "Jane Developer")
    _git(repository, "config", "user.email", "jane@example.com")
    return repository / "COMMIT_EDITMSG"


def _sign_off(message_file: Path, message: str, source: str = "message") -> str:
    message_file.write_text(message, encoding="utf-8")
    subprocess.run(
        ["bash", str(_SCRIPT), str(message_file)],
        check=True,
        cwd=message_file.parent,
        capture_output=True,
        text=True,
        timeout=30,
        env={**os.environ, **_ISOLATED_GIT, "PRE_COMMIT_COMMIT_MSG_SOURCE": source},
    )
    return message_file.read_text(encoding="utf-8")


def test_it_signs_a_message_that_carries_no_trailer(message_file: Path) -> None:
    # Act
    message = _sign_off(message_file, "a subject and nothing else\n")

    # Assert
    assert message.splitlines() == ["a subject and nothing else", "", _SIGN_OFF]


def test_it_adds_no_second_sign_off_to_a_message_committed_with_s(message_file: Path) -> None:
    # Act
    message = _sign_off(message_file, f"a subject\n\n{_SIGN_OFF}\n")

    # Assert
    assert message.count(_SIGN_OFF) == 1


def test_it_joins_the_trailer_block_a_co_author_opened(message_file: Path) -> None:
    # Arrange
    co_author = "Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"

    # Act
    message = _sign_off(message_file, f"a subject\n\n{co_author}\n")

    # Assert
    assert message.splitlines() == ["a subject", "", co_author, _SIGN_OFF]


def test_it_adds_the_author_sign_off_beside_another_persons(message_file: Path) -> None:
    # Arrange
    theirs = "Signed-off-by: Someone Else <other@example.com>"

    # Act
    message = _sign_off(message_file, f"a subject\n\n{theirs}\n")

    # Assert
    assert message.splitlines() == ["a subject", "", theirs, _SIGN_OFF]


def test_it_signs_nothing_on_a_merge_commit(message_file: Path) -> None:
    # Act
    message = _sign_off(message_file, "Merge branch 'other'\n", source="merge")

    # Assert
    assert message == "Merge branch 'other'\n"


def test_it_keeps_the_trailer_above_the_comments_the_editor_shows(message_file: Path) -> None:
    # Arrange
    comments = "# Please enter the commit message for your changes.\n#\n# On branch main\n"

    # Act
    message = _sign_off(message_file, f"a subject\n\n{comments}")

    # Assert
    assert message.splitlines()[:3] == ["a subject", "", _SIGN_OFF]
    assert message.endswith(comments)


def _configuration() -> dict[str, Any]:
    document: dict[str, Any] = yaml.safe_load(_CONFIG.read_text(encoding="utf-8"))
    return document


def _configured_hooks() -> list[dict[str, Any]]:
    return [hook for repository in _configuration()["repos"] for hook in repository["hooks"]]


def test_pre_commit_installs_the_hook_type_the_sign_off_hook_runs_in() -> None:
    # Act
    sign_off = next(hook for hook in _configured_hooks() if hook["id"] == "sign-off")

    # Assert
    assert sign_off["stages"] == ["prepare-commit-msg"]
    assert _configuration()["default_install_hook_types"] == ["pre-commit", "prepare-commit-msg"]


def test_every_other_hook_stays_on_the_pre_commit_stage() -> None:
    # Act
    relying_on_the_default = [hook["id"] for hook in _configured_hooks() if "stages" not in hook]

    # Assert
    # Without this default each of them would also run as a prepare-commit-msg hook, with
    # the commit message file as its one filename.
    assert _configuration()["default_stages"] == ["pre-commit"]
    assert relying_on_the_default, "every hook now names its own stage"
