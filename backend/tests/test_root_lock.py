from __future__ import annotations

import errno
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, BinaryIO

import pytest

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import root_lock
from tz_ps_conductor.errors import StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock

_CHILD = Path(__file__).resolve().parent / "support" / "root_lock_child.py"

StartChild = Callable[[], str]


@pytest.fixture
def start_child(tmp_path: Path) -> Iterator[StartChild]:
    children: list[subprocess.Popen[str]] = []

    def _start() -> str:
        child = subprocess.Popen(
            [sys.executable, str(_CHILD), str(tmp_path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        children.append(child)
        stdout = child.stdout
        assert stdout is not None
        lines: list[str] = []
        threading.Thread(
            target=lambda: lines.append(stdout.readline().strip()), daemon=True
        ).start()
        try:
            wait_until(lambda: bool(lines), "the child's status line")
        except AssertionError:
            child.terminate()
            child.wait(timeout=TIMEOUT_SECONDS)
            raise
        return lines[0]

    yield _start
    for child in children:
        child.kill()
        child.wait(timeout=TIMEOUT_SECONDS)


if sys.platform == "win32":
    import msvcrt

    def _try_lock(fileno: int) -> None:
        msvcrt.locking(fileno, msvcrt.LK_NBLCK, 1)

else:
    import fcntl

    def _try_lock(fileno: int) -> None:
        fcntl.flock(fileno, fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_a_backend_holding_the_root_refuses_another_one(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child() == "held"

    # Act
    with pytest.raises(StorageRootInUseError):
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    assert start_child() == "refused"


def test_a_backend_holding_the_root_holds_the_lock_file(
    start_child: StartChild, tmp_path: Path
) -> None:
    # Arrange
    assert start_child() == "held"

    # Act
    with (tmp_path / "state" / "conductor.lock").open("a+b") as conductor_lock:
        conductor_lock.seek(0)
        with pytest.raises((BlockingIOError, PermissionError)):
            _try_lock(conductor_lock.fileno())


def test_a_backend_that_fails_to_lock_closes_the_lock_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    opened: list[BinaryIO] = []
    open_path = Path.open

    def _open_and_keep(path: Path, *args: Any, **kwargs: Any) -> Any:
        lock_file = open_path(path, *args, **kwargs)
        opened.append(lock_file)
        return lock_file

    def _fail(fileno: int) -> None:
        raise OSError(errno.ENOLCK, "No locks available")

    monkeypatch.setattr(Path, "open", _open_and_keep)
    monkeypatch.setattr(root_lock, "_lock", _fail)

    # Act
    with pytest.raises(OSError) as failure:
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    # The traceback keeps the failed lock alive, so its file is not closed by being
    # collected.
    assert failure.tb is not None
    assert failure.value.errno == errno.ENOLCK
    assert [lock_file.closed for lock_file in opened] == [True]
