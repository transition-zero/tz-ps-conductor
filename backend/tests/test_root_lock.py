"""A backend from before the rename holds only ``composer.lock``; ``RootLock`` must exclude
it, and be excluded by it, whichever starts first."""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from tz_ps_conductor.errors import StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock

_CHILD = Path(__file__).resolve().parent / "support" / "root_lock_child.py"

StartChild = Callable[[str], str]


@pytest.fixture
def start_child(tmp_path: Path) -> Iterator[StartChild]:
    children: list[subprocess.Popen[str]] = []

    def _start(kind: str) -> str:
        child = subprocess.Popen(
            [sys.executable, str(_CHILD), kind, str(tmp_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        children.append(child)
        assert child.stdout is not None
        return child.stdout.readline().strip()

    yield _start
    for child in children:
        child.kill()
        child.wait()


def test_a_new_backend_takes_both_lock_files(tmp_path: Path) -> None:
    # Act
    lock = RootLock(tmp_path, tmp_path / "state")

    # Assert
    lock.stop()
    assert sorted(path.name for path in (tmp_path / "state").iterdir()) == [
        "composer.lock",
        "conductor.lock",
    ]


def test_an_old_backend_holding_the_root_refuses_a_new_one(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child("old") == "held"

    # Act
    with pytest.raises(StorageRootInUseError):
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    assert start_child("new") == "refused"


def test_a_new_backend_refused_by_an_old_one_releases_the_lock_it_took_first(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child("old") == "held"

    # Act
    with pytest.raises(StorageRootInUseError) as refusal:
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    # The traceback keeps the refused lock alive, as a caller that holds the error does,
    # so its files are not closed by being collected.
    assert refusal.tb is not None
    with (tmp_path / "state" / "conductor.lock").open("a+b") as conductor_lock:
        conductor_lock.seek(0)
        _try_lock(conductor_lock.fileno())


if sys.platform == "win32":
    import msvcrt

    def _try_lock(fileno: int) -> None:
        msvcrt.locking(fileno, msvcrt.LK_NBLCK, 1)

else:
    import fcntl

    def _try_lock(fileno: int) -> None:
        fcntl.flock(fileno, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_a_new_backend_holding_the_root_refuses_an_old_one(start_child: StartChild) -> None:
    # Arrange
    assert start_child("new") == "held"

    # Act
    old = start_child("old")

    # Assert
    assert old == "refused"


def test_a_new_backend_holding_the_root_refuses_another_new_one(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child("new") == "held"

    # Act
    with pytest.raises(StorageRootInUseError):
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    assert start_child("new") == "refused"


def test_a_new_backend_that_cannot_open_the_old_lock_releases_the_new_one(tmp_path: Path) -> None:
    # Arrange
    (tmp_path / "state" / "composer.lock").mkdir(parents=True)

    # Act
    with pytest.raises(OSError) as failure:
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    # The traceback keeps the failed lock alive, so its files are not closed by being
    # collected.
    assert failure.tb is not None
    with (tmp_path / "state" / "conductor.lock").open("a+b") as conductor_lock:
        conductor_lock.seek(0)
        _try_lock(conductor_lock.fileno())


def test_a_new_backend_holding_the_root_holds_the_new_lock_file(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child("new") == "held"

    # Act
    with (tmp_path / "state" / "conductor.lock").open("a+b") as conductor_lock:
        conductor_lock.seek(0)
        with pytest.raises((BlockingIOError, PermissionError)):
            _try_lock(conductor_lock.fileno())
