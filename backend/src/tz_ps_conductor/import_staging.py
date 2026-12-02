from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from tz_ps_conductor.errors import FileTooLargeError

IMPORT_STAGING_DIRECTORY = "imports"
"""Under the storage root, so in Docker an upload lands on the ``/data`` volume and not in
the container layer or a small system ``/tmp``."""


@dataclass(frozen=True)
class ImportStagingSpace:
    """Where an uploaded file waits for the import that reads it. The reader opens a path,
    which the object store never hands out."""

    directory: Path

    def build_path(self, staged_file: str) -> Path:
        return self.directory / staged_file

    def write_staged_file(
        self, chunks: Iterable[bytes], *, max_bytes: int | None, file_extension: str
    ) -> str:
        """Answers the staged file's name, which takes the file extension of the format the
        import names, so each reader opens a name it expects. A file refused for its size,
        or a write that fails, leaves nothing behind. ``max_bytes`` None sets no limit."""
        self.directory.mkdir(parents=True, exist_ok=True)
        staged_file = uuid4().hex + file_extension
        path = self.build_path(staged_file)
        try:
            with path.open("xb") as target:
                written = 0
                for chunk in chunks:
                    written += len(chunk)
                    if max_bytes is not None and written > max_bytes:
                        raise FileTooLargeError(max_bytes)
                    target.write(chunk)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return staged_file

    def discard(self, staged_file: str) -> None:
        self.build_path(staged_file).unlink(missing_ok=True)
