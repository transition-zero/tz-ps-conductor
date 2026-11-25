from __future__ import annotations

import os
import shutil
import stat
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from tz_ps_datawarehouse.config import (
    DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES,
    EXTRACTION_CACHE_DIRECTORY,
)

_ABANDONED_AFTER_NS = 24 * 3600 * 10**9
"""A day, longer than any read, so a scratch folder this old belongs to a read that
stopped."""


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

    def open_scratch(self) -> TemporaryDirectory[str]:
        """Inside the directory, so a file links between the two rather than copying."""
        self.directory.mkdir(parents=True, exist_ok=True)
        return TemporaryDirectory(dir=self.directory)

    def extract(self, object_id: str, destination: Path, write: Callable[[Path], None]) -> None:
        """``destination``, under ``open_scratch``, becomes the object's file: a hard link
        to the one held, or what ``write`` writes there, which is then published."""
        destination.parent.mkdir(parents=True, exist_ok=True)
        cached = self.directory / object_id
        try:
            _update_read_time(cached)
            os.link(cached, destination)
            return
        except FileNotFoundError:
            pass
        write(destination)
        _update_read_time(destination)
        try:
            os.link(destination, cached)
        except FileExistsError:
            pass
        except OSError:
            # A filesystem with no hard links keeps nothing.
            return
        self.discard_least_recent()

    def discard_least_recent(self) -> None:
        """Removes the scratch folders reads that stopped left, whose links keep evicted
        files on disk, then the least recently read files past the limit."""
        if not self.directory.is_dir():
            return
        abandoned_before = time.time_ns() - _ABANDONED_AFTER_NS
        held = []
        for path in self.directory.iterdir():
            try:
                found = path.stat()
            except FileNotFoundError:
                continue
            if stat.S_ISDIR(found.st_mode) and found.st_mtime_ns < abandoned_before:
                shutil.rmtree(path, ignore_errors=True)
            elif stat.S_ISREG(found.st_mode):
                held.append((found.st_mtime_ns, found.st_size, path))
        total = sum(size for _, size, _ in held)
        for _, size, path in sorted(held):
            if total <= self.limit_bytes:
                return
            try:
                path.unlink(missing_ok=True)
            except PermissionError:
                # Windows: a reader holds it open.
                continue
            total -= size


def _update_read_time(path: Path) -> None:
    now = time.time_ns()
    os.utime(path, ns=(now, now))
