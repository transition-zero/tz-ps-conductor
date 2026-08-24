"""The FileLoader contract: a path becomes a framework's own network object."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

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
