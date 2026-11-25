from __future__ import annotations

import os
import shutil
import stat
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from tz_ps_datawarehouse.config import (
    DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES,
    EXTRACTION_CACHE_DIRECTORY,
)


@dataclass(frozen=True)
class ExtractionCache:
    """One file for each git object, named by its id, so a file never goes stale. Every
    process on the machine shares the directory, so a file is written under a name of its
    own and renamed into place. A file's modification time is when it was last read."""

    directory: Path
    limit_bytes: int

    @classmethod
    def build_default(cls, root: Path) -> ExtractionCache:
        return cls(root / EXTRACTION_CACHE_DIRECTORY, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES)

    def open_scratch(self) -> TemporaryDirectory[str]:
        """On the cache's own disk, so ``extract`` links a file there rather than copying it."""
        self.directory.mkdir(parents=True, exist_ok=True)
        return TemporaryDirectory(dir=self.directory)

    def extract(self, object_id: str, destination: Path, write: Callable[[Path], None]) -> None:
        """``destination`` becomes a hard link to the object's file, which ``write``
        writes first when no file holds it."""
        destination.parent.mkdir(parents=True, exist_ok=True)
        cached = self.directory / object_id
        try:
            _update_read_time(cached)
            _write_link(cached, destination)
            return
        except FileNotFoundError:
            pass
        self.directory.mkdir(parents=True, exist_ok=True)
        descriptor, name = tempfile.mkstemp(
            dir=self.directory, prefix=f"{object_id}.", suffix=".partial"
        )
        os.close(descriptor)
        partial = Path(name)
        write(partial)
        _update_read_time(partial)
        # Linked before the rename, so no other process can evict it from under this read.
        _write_link(partial, destination)
        try:
            partial.replace(cached)
        except PermissionError:
            # Windows: another process put the same object there first, and a reader holds it.
            partial.unlink()
        self._discard_least_recent()

    def _discard_least_recent(self) -> None:
        held = []
        for path in self.directory.iterdir():
            try:
                found = path.stat()
            except FileNotFoundError:
                continue
            if stat.S_ISREG(found.st_mode):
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


def _write_link(source: Path, destination: Path) -> None:
    try:
        os.link(source, destination)
    except FileNotFoundError:
        raise
    except OSError:
        # A filesystem with no hard links.
        shutil.copyfile(source, destination)
