"""The network file format contracts. A file package advertises one class for each format
under ``NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP``, and the server builds it with no
argument. The server reads a format's abilities from the Protocols its instance satisfies,
by ``isinstance``, so a class need not subclass them."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol, runtime_checkable

from tz_ps_models import NetworkModel

NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP = "tz_ps_composer.network_file_formats"


@runtime_checkable
class NetworkFileFormat(Protocol):
    """The server loads the class in the API process, so the module that the entry point
    names must not import the framework's own library at its top."""

    format: str
    """A client matches on it, so it never changes."""
    framework: str
    title: str
    file_extension: str
    """With its leading dot, as ``".nc"``."""
    is_self_contained: bool
    """False when a read can open other files that the file names."""


@runtime_checkable
class NetworkFileReader(NetworkFileFormat, Protocol):
    def read(self, path: Path) -> Any:
        """Answers the framework's own loaded object, which this package may not name.
        Raises ``NetworkLoadError`` for a file that cannot be read."""
        ...


@runtime_checkable
class NetworkFileWriter(NetworkFileFormat, Protocol):
    def write(self, model: NetworkModel, path: Path) -> None: ...
