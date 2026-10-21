"""The FileWriter contract: a network model becomes its framework's own network file."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from tz_ps_models import NetworkModel

FILE_WRITER_ENTRY_POINT_GROUP = "tz_ps_composer.file_writers"
"""The entry-point group a framework's writer registers under, spelled once for the
writer's packaging and the composition root's lookup, as the loader's group is."""

FileWriter = Callable[[NetworkModel, Path], None]
"""Writes the model to ``path``, with any file the format keeps beside it.

A write is whole or absent: a refusal or a failure part-way leaves no file at ``path`` or
beside it that the write created, and a file already at ``path`` is replaced. Raises
``NetworkWriteError`` for a refusal, naming the slug and the path.
"""


class NetworkWriteError(Exception):
    """A network could not be written. ``slug`` is a fixed word a caller branches on, such
    as ``irregular-time-axis``; ``detail`` is a sentence that may be reworded.

    Every argument reaches ``Exception.__init__``, as ``NetworkLoadError``'s do, so the
    error rebuilds from ``args`` across a process.
    """

    def __init__(self, slug: str, path: Path, detail: str) -> None:
        super().__init__(slug, path, detail)
        self.slug = slug
        self.path = path
        self.detail = detail

    def __str__(self) -> str:
        return f"{self.slug}: {self.path}: {self.detail}"
