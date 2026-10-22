from __future__ import annotations

import sys
from pathlib import Path

import pytest
from tz_ps_solver_sienna.run_directory import RUNS_DIRECTORY, open_run_directory


def test_the_run_directory_is_made_under_the_spill_directory(tmp_path: Path) -> None:
    # Act
    with open_run_directory(tmp_path) as directory:
        made = directory

    # Assert
    assert made.parent == tmp_path / RUNS_DIRECTORY


def test_the_run_directory_is_removed_when_the_attempt_ends(tmp_path: Path) -> None:
    # Act
    with open_run_directory(tmp_path) as directory:
        (directory / "result.json").write_text("{}", encoding="utf-8")

    # Assert
    assert not directory.exists()


def test_the_run_directory_is_removed_when_the_attempt_fails(tmp_path: Path) -> None:
    # Act
    with pytest.raises(RuntimeError), open_run_directory(tmp_path) as directory:
        raise RuntimeError("the runtime failed")

    # Assert
    assert not directory.exists()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no POSIX modes")
def test_the_run_directory_is_readable_by_its_owner_only(tmp_path: Path) -> None:
    # Act
    with open_run_directory(tmp_path) as directory:
        mode = directory.stat().st_mode & 0o777

    # Assert
    assert mode == 0o700
