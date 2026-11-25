from __future__ import annotations

import os
import shutil
import stat
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from tempfile import mkdtemp
from typing import BinaryIO

from tz_ps_datawarehouse.config import (
    DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES,
    EXTRACTION_CACHE_DIRECTORY,
)

_LOCK_FILE = ".lock"
"""Held by a read for as long as its scratch folder lives, and let go when the file closes
or the process stops, so a folder whose lock can be taken belongs to no read."""


@dataclass(frozen=True)
class ExtractionCache:
    """One file for each git object, named by its id, so a file never goes stale. Every
    process on the machine shares the directory. A read writes an object in its own
    scratch folder and publishes it with one hard link, so the directory's files are
    whole and eviction never meets one being written. A file's modification time is when
    it was last read."""

    directory: Path
    limit_bytes: int

    @classmethod
    def build_default(cls, root: Path) -> ExtractionCache:
        return cls(root / EXTRACTION_CACHE_DIRECTORY, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES)

    @contextmanager
    def open_scratch(self) -> Iterator[Path]:
        """A read's folder, inside the directory so a file links between the two rather
        than copying. The cache is swept once the read ends."""
        self.directory.mkdir(parents=True, exist_ok=True)
        scratch = Path(mkdtemp(dir=self.directory))
        try:
            with (scratch / _LOCK_FILE).open("w+b") as lock:
                _mark_held(lock, wait=True)
                # Written once locked, so an empty lock file is a read still starting.
                lock.write(b"1")
                lock.flush()
                yield scratch
        finally:
            _discard_scratch(scratch)
            self.discard_least_recent()

    def extract(self, object_id: str, destination: Path, write: Callable[[Path], None]) -> None:
        """``destination``, under ``open_scratch``, becomes the object's file: a hard link
        to the one held, or what ``write`` writes there, which is then published unless
        it alone is over the limit."""
        destination.parent.mkdir(parents=True, exist_ok=True)
        cached = self.directory / object_id
        try:
            _update_read_time(cached)
            os.link(cached, destination)
            return
        except OSError:
            # Absent, or, on Windows, being removed by another process.
            pass
        write(destination)
        if destination.stat().st_size > self.limit_bytes:
            return
        _update_read_time(destination)
        # Synced first, or a power cut can keep the link but not the data. The link fails
        # when another read published it first, or on a filesystem with no hard links.
        with suppress(OSError):
            with destination.open("r+b") as written:
                os.fsync(written.fileno())
            os.link(destination, cached)

    def discard_least_recent(self) -> None:
        """Removes the scratch folders of reads that stopped, whose links keep evicted
        files on disk, then the least recently read files past the limit."""
        try:
            listed = list(self.directory.iterdir())
        except OSError:
            # Absent, or refused; the next read sweeps, and a read never fails on it.
            return
        held = []
        for path in listed:
            try:
                found = path.stat()
            except OSError:
                continue
            if stat.S_ISDIR(found.st_mode):
                _discard_if_abandoned(path)
            elif stat.S_ISREG(found.st_mode):
                held.append((found.st_mtime_ns, found.st_size, path))
        total = sum(size for _, size, _ in held)
        for _, size, path in sorted(held):
            if total <= self.limit_bytes:
                return
            try:
                path.unlink(missing_ok=True)
            except OSError:
                # Windows: a reader holds it open.
                continue
            total -= size


def _discard_if_abandoned(scratch: Path) -> None:
    try:
        lock = (scratch / _LOCK_FILE).open("r+b")
    except OSError:
        return
    with lock:
        try:
            if not _mark_held(lock, wait=False):
                return
            abandoned = os.fstat(lock.fileno()).st_size > 0
        except OSError:
            return
    if abandoned:
        _discard_scratch(scratch)


def _discard_scratch(scratch: Path) -> None:
    """Keeps the lock file until nothing else is left, so a folder Windows could not empty,
    because another read holds one of its files open, is still swept later."""
    try:
        for child in scratch.iterdir():
            if child.name == _LOCK_FILE:
                continue
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            else:
                with suppress(OSError):
                    child.unlink()
        if [child.name for child in scratch.iterdir()] not in ([], [_LOCK_FILE]):
            return
    except OSError:
        # Another read's sweep removed it first, or, on Windows, is removing it.
        return
    with suppress(OSError):
        (scratch / _LOCK_FILE).unlink(missing_ok=True)
        scratch.rmdir()


def _update_read_time(path: Path) -> None:
    now = time.time_ns()
    os.utime(path, ns=(now, now))


if sys.platform == "win32":
    import msvcrt

    def _mark_held(file: BinaryIO, *, wait: bool) -> bool:
        file.seek(0)
        try:
            msvcrt.locking(file.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
        except OSError:
            if wait:
                raise
            return False
        return True

else:
    import fcntl

    def _mark_held(file: BinaryIO, *, wait: bool) -> bool:
        try:
            fcntl.flock(file.fileno(), fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            return False
        return True
