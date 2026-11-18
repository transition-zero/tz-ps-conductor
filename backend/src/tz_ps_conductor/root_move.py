"""The default storage root was ``~/tz-ps-composer`` before the rename to Conductor. The
first config read of a process that uses the default moves it to ``~/tz-ps-conductor``,
and ``tz-ps-conductor migrate-root`` does the same for the desktop app, which reads the
config file itself before it starts the backend."""

from __future__ import annotations

import json
import logging
import os
import sys
import time
from enum import StrEnum
from pathlib import Path
from typing import BinaryIO

from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH, STATE_DIRECTORY

from tz_ps_conductor.errors import StorageRootInUseError, StorageRootNotMovedError
from tz_ps_conductor.root_lock import RootLock

FORMER_DEFAULT_ROOT_PATH = "~/tz-ps-composer"
CONFIG_FILENAME = "config.json"
# Beside both roots, so that it exists before and after the move.
_MOVE_LOCK_PATH = "~/.tz-ps-conductor-move.lock"
_MOVE_LOCK_POLL_SECONDS = 0.05
# A move is a lock, a small file write and a rename, so a minute means the other process
# is stuck. The desktop app gives migrate-root twice this before it gives up.
_MOVE_LOCK_DEADLINE_SECONDS = 60.0

logger = logging.getLogger(__name__)

if sys.platform == "win32":
    import msvcrt

    def _can_lock_now(fileno: int) -> bool:
        try:
            msvcrt.locking(fileno, msvcrt.LK_NBLCK, 1)
        except (BlockingIOError, PermissionError):
            return False
        return True

else:
    import fcntl

    def _can_lock_now(fileno: int) -> bool:
        try:
            fcntl.flock(fileno, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, PermissionError):
            return False
        return True


class RootMove(StrEnum):
    MOVED = "MOVED"
    OLD_REMAINS = "OLD_REMAINS"


def migrate_default_root() -> RootMove | None:
    """Raises StorageRootInUseError, moving nothing, while a backend holds the old root,
    and StorageRootNotMovedError when the move cannot be made safely. The caller decides
    that no override names the root, and logs the answer with ``log_root_move`` once
    logging is configured. ``None`` when there is no old root."""
    old = Path(FORMER_DEFAULT_ROOT_PATH).expanduser()
    if not old.is_dir():
        return None
    new = Path(DEFAULT_ROOT_PATH).expanduser()
    with _open_move_lock():
        if not old.is_dir():
            return None
        if new.exists():
            return RootMove.OLD_REMAINS
        _rename_root(old, new)
        return RootMove.MOVED


def log_root_move(move: RootMove) -> None:
    old, new = (Path(path).expanduser() for path in (FORMER_DEFAULT_ROOT_PATH, DEFAULT_ROOT_PATH))
    if move is RootMove.MOVED:
        logger.info("moved the storage root %s to %s", old, new)
    else:
        logger.warning("using %s; %s remains, and nothing in it is read", new, old)


def _open_move_lock() -> BinaryIO:
    lock_file = Path(_MOVE_LOCK_PATH).expanduser().open("a+b")
    try:
        # msvcrt locks from the file position, so every process must lock byte 0.
        lock_file.seek(0)
        if not _can_lock_now(lock_file.fileno()):
            logger.warning("waiting for another process to move %s", FORMER_DEFAULT_ROOT_PATH)
            deadline = time.monotonic() + _MOVE_LOCK_DEADLINE_SECONDS
            while not _can_lock_now(lock_file.fileno()):
                if time.monotonic() > deadline:
                    raise StorageRootNotMovedError(
                        Path(FORMER_DEFAULT_ROOT_PATH).expanduser(),
                        f"another process has held {lock_file.name} for "
                        f"{_MOVE_LOCK_DEADLINE_SECONDS:.0f} seconds",
                    )
                time.sleep(_MOVE_LOCK_POLL_SECONDS)
    except BaseException:
        lock_file.close()
        raise
    return lock_file


def _rename_root(old: Path, new: Path) -> None:
    """The config file is rewritten before the rename, so a crash or a failed rename
    between the two leaves an old root whose config no longer names it, which the next
    start moves."""
    lock = RootLock(old, old / STATE_DIRECTORY)
    try:
        _write_moved_config(old / CONFIG_FILENAME, old)
        if sys.platform == "win32":
            # Windows refuses to rename a folder that holds an open file.
            lock.stop()
            try:
                old.rename(new)
            except OSError as exc:
                raise StorageRootInUseError(old) from exc
        else:
            try:
                old.rename(new)
            except OSError as exc:
                raise StorageRootNotMovedError(old, f"renaming it to {new} failed: {exc}") from exc
    finally:
        lock.stop()


def _write_moved_config(path: Path, old: Path) -> None:
    """Points a ``storage.root_path`` that names the old root at the new default, so the
    next start does not create an empty old root. A file that cannot be read stops the
    move, since whether it names the old root cannot be told. A symbolic link stays one:
    its target is rewritten."""
    if not path.exists():
        return
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise StorageRootNotMovedError(old, f"{path} cannot be read: {exc}") from exc
    if not isinstance(document, dict):
        raise StorageRootNotMovedError(old, f"{path} must hold a mapping of config keys")
    storage = document.get("storage")
    if not isinstance(storage, dict) or not _is_old_root(storage.get("root_path"), old):
        return
    storage["root_path"] = DEFAULT_ROOT_PATH
    target = path.resolve()
    partial = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    try:
        partial.write_text(f"{json.dumps(document, indent=2)}\n", encoding="utf-8")
        os.replace(partial, target)
    except OSError as exc:
        partial.unlink(missing_ok=True)
        raise StorageRootNotMovedError(old, f"rewriting {path} failed: {exc}") from exc


def _is_old_root(root_path: object, old: Path) -> bool:
    """A relative path is read against the working folder, as the config read reads it."""
    if not isinstance(root_path, str):
        return False
    try:
        return os.path.samefile(Path(root_path).expanduser(), old)
    except OSError:
        return False
