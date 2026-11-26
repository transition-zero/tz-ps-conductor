"""The FileLoader contract: a path becomes a framework's own network object."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

FILE_LOADER_ENTRY_POINT_GROUP = "tz_ps_composer.file_loaders"
"""The entry-point group a framework's reader registers under.

Named once here because two parties spell it: the reader declares it in its packaging,
and the composition root looks it up. Two spellings would match nothing and report the
reader as not installed, which looks identical to a missing extra.
"""

FileLoader = Callable[[Path | str], Any]
"""Reads a network file and returns the framework's own loaded object.

Returns ``Any`` because this package may not name a framework's types, and the caller
hands the result straight back to that framework to interpret.

Raises ``NetworkLoadError`` carrying a ``LoadFailureReason`` for anything that cannot
be read, so a caller can branch on the reason rather than on an exception type it would
have to know a framework to recognise.
"""


@runtime_checkable
class SeriesFileLoader(Protocol):
    """A loader whose network file names a second file that holds its series. Called as a
    ``FileLoader``, it finds that file beside the document."""

    def load_with_series_file(
        self, document: Path, series_file: Path | None, *, series_file_name: str | None
    ) -> Any:
        """Reads ``document`` with its series from ``series_file``, which was uploaded as
        ``series_file_name``, or with none. It never looks beside ``document``, where an
        upload's neighbours are other uploads. Raises ``NetworkLoadError`` as a
        ``FileLoader`` does, also when the file given is not the one the document names."""
        ...
