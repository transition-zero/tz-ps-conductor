"""The network file format contracts. A file package advertises one class for each format
under ``NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP``, and the server builds it with no
argument. A format subclasses the ability it offers, and the server reads its abilities
from its base classes, by ``isinstance``, so a format that only reads must not subclass
``NetworkFileWriter``. A format that both reads and writes subclasses both."""

from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkModel

NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP = "tz_ps_conductor.network_file_formats"


class NetworkFileFormat(ABC):
    """The server loads the class in the API process, so the module that the entry point
    names must not import the framework's own library at its top.

    A base class cannot force a subclass to set these, so the server checks each one and
    leaves out a format that misses one or gives it the wrong type.
    """

    format: str
    """A client matches on it, so it never changes."""
    framework: str
    title: str
    file_extension: str
    """With its leading dot, as ``".nc"``."""
    is_self_contained: bool
    """False when a read can open other files that the file names."""


class NetworkFileReader(NetworkFileFormat):
    @abstractmethod
    def read(self, path: Path) -> Any:
        """Answers the framework's own loaded object, which this package may not name.
        Raises ``NetworkLoadError`` for a file that cannot be read."""


class NetworkFileWriter(NetworkFileFormat):
    holds_results: bool = False
    """True when the file of a solved network holds its outputs and its objective."""

    @abstractmethod
    def write(self, model: NetworkModel, path: Path) -> None:
        """Raises ``UnwritableNetworkError`` for a network this format cannot write, with
        one located problem for each place it refused and none where it locates nothing.
        A fault the writer does not recognise reaches the caller as it is."""
