"""The default storage root was ``~/tz-ps-composer`` before the rename to Conductor. The
first config read of a process that uses the default moves it to ``~/tz-ps-conductor``,
and ``tz-ps-conductor migrate-root`` does the same for the desktop app, which reads the
config file itself before it starts the backend."""

from __future__ import annotations

import json
import logging
import os
import stat
import sys
import time
from enum import StrEnum
from pathlib import Path
from typing import BinaryIO

from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH, STATE_DIRECTORY

from tz_ps_conductor.errors import StorageRootNotMovedError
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
    OLD_CONFIG_IGNORED = "OLD_CONFIG_IGNORED"
    """An override names the root, and the old root still holds a config file."""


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


def find_ignored_old_config() -> RootMove | None:
    """For a start whose config names its own root, so nothing moves."""
    old_config = Path(FORMER_DEFAULT_ROOT_PATH).expanduser() / CONFIG_FILENAME
    return RootMove.OLD_CONFIG_IGNORED if old_config.exists() else None


def log_root_move(move: RootMove) -> None:
    old, new = (Path(path).expanduser() for path in (FORMER_DEFAULT_ROOT_PATH, DEFAULT_ROOT_PATH))
    if move is RootMove.MOVED:
        logger.info("moved the storage root %s to %s", old, new)
    elif move is RootMove.OLD_REMAINS:
        logger.warning("using %s; %s remains, and nothing in it is read", new, old)
    else:
        logger.warning(
            "the config names the storage root, so %s is ignored and nothing moves",
            old / CONFIG_FILENAME,
        )


def _open_move_lock() -> BinaryIO:
    path = Path(_MOVE_LOCK_PATH).expanduser()
    try:
        lock_file = path.open("a+b")
    except OSError as exc:
        old = Path(FORMER_DEFAULT_ROOT_PATH).expanduser()
        raise StorageRootNotMovedError(old, f"{path} cannot be opened: {exc}") from exc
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
    path = old / CONFIG_FILENAME
    locks: list[RootLock] = []
    try:
        locks.append(_take_root_lock(old, old))
        # Read once: the file may be a pipe, which a second read would wait on for ever.
        document = _read_old_config(path, old)
        for root in _find_configured_root_inside(document, old):
            locks.append(_take_root_lock(root, old))
    except BaseException:
        for lock in locks:
            lock.stop()
        raise
    try:
        rewritten = document is not None and _write_moved_config(path, document, old)
        if sys.platform == "win32":
            # Windows refuses to rename a folder that holds an open file.
            for lock in locks:
                lock.stop()
        try:
            old.rename(new)
        except OSError as exc:
            note = (
                f"; its {CONFIG_FILENAME} already names {new}, so the next start moves it"
                if rewritten
                else ""
            )
            raise StorageRootNotMovedError(
                old, f"renaming it to {new} failed: {exc}{note}"
            ) from exc
    finally:
        for lock in locks:
            lock.stop()


def _take_root_lock(root: Path, old: Path) -> RootLock:
    try:
        return RootLock(root, root / STATE_DIRECTORY)
    except OSError as exc:
        raise StorageRootNotMovedError(old, f"the lock of {root} cannot be taken: {exc}") from exc


def _read_old_config(path: Path, old: Path) -> dict[str, object] | None:
    """A file that cannot be read stops the move, since what it names cannot be told."""
    # lexists, not exists: a link whose target cannot be reached must stop the move, not
    # count as no config.
    if not os.path.lexists(path):
        return None
    try:
        text = path.read_text(encoding="utf-8")
        document = json.loads(text) if text.strip() else {}
    except (OSError, ValueError) as exc:
        raise StorageRootNotMovedError(old, f"{path} cannot be read: {exc}") from exc
    if not isinstance(document, dict):
        raise StorageRootNotMovedError(old, f"{path} must hold a mapping of config keys")
    return document


def _find_configured_root_inside(document: dict[str, object] | None, old: Path) -> tuple[Path, ...]:
    """The root the old config names inside the old root, once a backend has used it: that
    backend locks this root's state folder, not the old root's."""
    storage = document.get("storage") if document is not None else None
    root_path = storage.get("root_path") if isinstance(storage, dict) else None
    if not isinstance(root_path, str):
        return ()
    root = Path(root_path).expanduser()
    inside = root.is_relative_to(old) or root.resolve().is_relative_to(old.resolve())
    if not inside or root.resolve() == old.resolve() or not (root / STATE_DIRECTORY).is_dir():
        return ()
    return (root,)


def _write_moved_config(path: Path, document: dict[str, object], old: Path) -> bool:
    """Points ``storage.root_path`` and ``logging.file.path`` at the same place under the
    new default when they lie under the old root, so the next start neither creates an
    empty old root nor logs into one, and answers whether it wrote. A link to a file inside
    the old root is made relative, so it still reads after the rename; any link keeps its
    target, which is what is rewritten."""
    target = path.resolve()
    if path.is_symlink():
        # The file itself when it lies in the old root, since a link on the way may name
        # the old root; otherwise the link as written, as one that reaches an outside
        # file through a link inside the old root still names the old root's path.
        written = Path(os.path.normpath(path.parent / os.readlink(path)))
        if target.is_relative_to(old.resolve()):
            _write_relative_link(path, target, old, path.parent.resolve())
        elif written.is_relative_to(old):
            _write_relative_link(path, written, old, path.parent)
    changed = False
    for section, key in (("storage", ("root_path",)), ("logging", ("file", "path"))):
        holder: object = document.get(section)
        for name in key[:-1]:
            holder = holder.get(name) if isinstance(holder, dict) else None
        if not isinstance(holder, dict):
            continue
        moved = _build_moved_path(holder.get(key[-1]), old)
        if moved is not None:
            holder[key[-1]] = moved
            changed = True
    if not changed:
        return False
    partial = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    try:
        # Created with the file's own mode, so a private config never becomes readable.
        mode = stat.S_IMODE(target.stat().st_mode)
        descriptor = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
        os.chmod(partial, mode)
        with os.fdopen(descriptor, "w", encoding="utf-8") as partial_file:
            partial_file.write(f"{json.dumps(document, indent=2)}\n")
        os.replace(partial, target)
    except OSError as exc:
        partial.unlink(missing_ok=True)
        raise StorageRootNotMovedError(old, f"rewriting {path} failed: {exc}") from exc
    return True


def _write_relative_link(path: Path, target: Path, old: Path, base: Path) -> None:
    partial = path.with_name(f"{path.name}.{os.getpid()}.link")
    try:
        partial.symlink_to(os.path.relpath(target, base))
        os.replace(partial, path)
    except OSError as exc:
        partial.unlink(missing_ok=True)
        raise StorageRootNotMovedError(old, f"relinking {path} failed: {exc}") from exc


def _build_moved_path(value: object, old: Path) -> str | None:
    """``None`` for a value that does not lie under the old root. A relative path is read
    against the working folder, as the config read reads it."""
    if not isinstance(value, str):
        return None
    inner = _find_inner_path(Path(value).expanduser(), old)
    if inner is None:
        return None
    return DEFAULT_ROOT_PATH if inner == "." else f"{DEFAULT_ROOT_PATH}/{inner}"


def _find_inner_path(path: Path, old: Path) -> str | None:
    """Where ``path`` lies under ``old``. With links followed first, so a link to an
    absolute path inside the old root names where the data really is, which moves with it;
    then as spelt, so a path through a link inside the old root to an outside folder, such
    as ``data`` pointing at ``/srv/data``, keeps reaching it through the moved link."""
    for candidate, root in (
        (path.resolve(), old.resolve()),
        (Path(os.path.normpath(path.absolute())), Path(os.path.normpath(old.absolute()))),
    ):
        if candidate.is_relative_to(root):
            return candidate.relative_to(root).as_posix()
    return None


def validate_config_file_stays(config_file: Path, variable: str) -> None:
    """Raises StorageRootNotMovedError when ``variable`` names a file inside the old root
    that the move would take away, so the next start would find nothing at that path."""
    old = Path(FORMER_DEFAULT_ROOT_PATH).expanduser()
    if not old.is_dir() or Path(DEFAULT_ROOT_PATH).expanduser().exists():
        return
    if _find_inner_path(config_file, old) is not None:
        raise StorageRootNotMovedError(
            old,
            f"{variable} names {config_file}, inside it, which the move would take away; "
            f"move that file out of {old}, or point {variable} at another, then start again",
        )
