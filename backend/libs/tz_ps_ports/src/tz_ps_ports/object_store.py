from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager
from typing import Protocol

from tz_ps_models import ObjectKey

from tz_ps_ports.streams import SeekableBinaryStream, WritableBinaryStream


class ObjectStore(Protocol):
    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        """The object's bytes, from a stream that answers ``seek`` and ``tell``.

        A parquet reader jumps to the footer at the end before it reads any row group,
        and DuckDB reads through this stream rather than through a path. An adapter for
        a remote store may hold the rule by staging the object on local disk as the
        stream opens.

        Raise ``ObjectNotFoundError`` when there is no object at ``key``.
        """
        ...

    def open_for_write(self, key: ObjectKey) -> AbstractContextManager[WritableBinaryStream]:
        """A stream to write the object through.

        The object changes only when the block exits without an exception. A block that
        raises leaves the object exactly as it was, so a crashed solve never leaves a
        half-written parquet object that reads as a whole one. This is why a write is a
        context manager and a read is not: only a write needs to know how the block
        ended.

        A write to a key that already holds an object replaces it. A retried attempt
        writes the keys its predecessor wrote, so a refusal would fail every retry.
        """
        ...

    def exists(self, key: ObjectKey) -> bool:
        """Must be side-effect free."""
        ...

    def discard(self, key: ObjectKey) -> None:
        """Raise nothing when there is no object at ``key``.

        Delete an unfinished write to ``key`` as well. A killed process leaves one
        behind, and no listing shows it, so only the key reaches it.
        """
        ...

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        """Every key at or below ``prefix``, in lexical order.

        Match on a whole segment and never on characters: ``run/21`` is not under
        ``run/2``.
        """
        ...
