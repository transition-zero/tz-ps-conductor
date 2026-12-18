from __future__ import annotations

import errno
import subprocess
import sys
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, BinaryIO

import pytest

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import root_lock
from tz_ps_conductor.errors import StorageRootInUseError
from tz_ps_conductor.root_lock import RootLock

_CHILD = Path(__file__).resolve().parent / "support" / "root_lock_child.py"

StartChild = Callable[..., str]


class _Children:
    def __init__(self, root: Path) -> None:
        self._root = root
        self._children: list[subprocess.Popen[str]] = []

    def start(self, *executor_ids: str) -> str:
        child = subprocess.Popen(
            [sys.executable, str(_CHILD), str(self._root), *executor_ids],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        self._children.append(child)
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

    def kill(self) -> None:
        for child in self._children:
            child.kill()
            child.wait(timeout=TIMEOUT_SECONDS)


@pytest.fixture
def children(tmp_path: Path) -> Iterator[_Children]:
    started = _Children(tmp_path)
    yield started
    started.kill()


@pytest.fixture
def start_child(children: _Children) -> StartChild:
    return children.start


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


def test_a_lock_waits_for_the_os_to_release_the_lock_of_a_holder_that_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    attempts: list[int] = []

    def _lock_on_the_third_attempt(fileno: int) -> None:
        attempts.append(fileno)
        if len(attempts) < 3:
            raise PermissionError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(root_lock, "_lock", _lock_on_the_third_attempt)
    monkeypatch.setattr(root_lock, "_RELEASE_SECONDS", TIMEOUT_SECONDS)

    # Act
    lock = RootLock(tmp_path, tmp_path / "state")

    # Assert
    lock.stop()
    assert len(attempts) == 3


def test_a_lock_refuses_a_root_whose_lock_outlasts_the_wait_for_its_release(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    # A clock that moves only when the lock sleeps, so a stalled runner cannot use up the
    # wait before a retry.
    now = [0.0]

    def _sleep(seconds: float) -> None:
        now[0] += seconds

    def _refuse(fileno: int) -> None:
        raise PermissionError(errno.EACCES, "Permission denied")

    monkeypatch.setattr(root_lock, "_lock", _refuse)
    monkeypatch.setattr(root_lock, "_RELEASE_SECONDS", 1.0)
    monkeypatch.setattr(root_lock, "time", SimpleNamespace(monotonic=lambda: now[0], sleep=_sleep))

    # Act
    with pytest.raises(StorageRootInUseError):
        RootLock(tmp_path, tmp_path / "state")

    # Assert
    assert now[0] >= 1.0


def test_a_lock_names_the_executor_of_a_holder_that_ended_without_its_stop(
    children: _Children, tmp_path: Path
) -> None:
    # Arrange
    assert children.start("executor-1", "executor-2") == "held"
    children.kill()

    # Act
    lock = RootLock(tmp_path, tmp_path / "state")

    # Assert
    try:
        assert lock.find_unstopped_executor_id() == "executor-2"
    finally:
        lock.stop()


def test_a_lock_names_no_executor_after_a_holder_that_stopped(tmp_path: Path) -> None:
    # Arrange
    stopped = RootLock(tmp_path, tmp_path / "state")
    stopped.write_executor_id("executor-1")
    stopped.stop()

    # Act
    lock = RootLock(tmp_path, tmp_path / "state")

    # Assert
    try:
        assert lock.find_unstopped_executor_id() is None
    finally:
        lock.stop()


def test_a_holder_that_writes_no_executor_keeps_the_one_the_lock_names(
    children: _Children, tmp_path: Path
) -> None:
    # Arrange
    assert children.start("executor-1") == "held"
    children.kill()
    RootLock(tmp_path, tmp_path / "state").stop()

    # Act
    lock = RootLock(tmp_path, tmp_path / "state")

    # Assert
    try:
        assert lock.find_unstopped_executor_id() == "executor-1"
    finally:
        lock.stop()
