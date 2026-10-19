from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from tz_ps_composer.errors import FileTooLargeError

IMPORT_STAGING_DIRECTORY = "imports"
"""Under the storage root, so in Docker an upload lands on the ``/data`` volume and not in
the container layer or a small system ``/tmp``."""

# Must stay .nc: the Calliope reader chooses NetCDF or YAML by suffix, and a YAML reader
# follows the imports and file paths a model.yaml names anywhere on disk. An upload must
# never be read as one.
_STAGED_SUFFIX = ".nc"


@dataclass(frozen=True)
class ImportStagingSpace:
    """Where an uploaded file waits for the import that reads it. The reader opens a path,
    which the object store never hands out."""

    directory: Path

    def build_path(self, staged_file: str) -> Path:
        return self.directory / staged_file

    def write_staged_file(self, chunks: Iterable[bytes], *, max_bytes: int) -> str:
        """Answers the staged file's name. A file refused for its size, or a write that
        fails, leaves nothing behind."""
        self.directory.mkdir(parents=True, exist_ok=True)
        staged_file = uuid4().hex + _STAGED_SUFFIX
        path = self.build_path(staged_file)
        try:
            with path.open("xb") as target:
                written = 0
                for chunk in chunks:
                    written += len(chunk)
                    if written > max_bytes:
                        raise FileTooLargeError(max_bytes)
                    target.write(chunk)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return staged_file

    def discard(self, staged_file: str) -> None:
        self.build_path(staged_file).unlink(missing_ok=True)
