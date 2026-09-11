"""The ObjectStore contract: read and write access to exactly one object."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager
from typing import BinaryIO, Protocol

from tz_ps_models import ObjectKey


class ObjectStore(Protocol):
    key: ObjectKey

    def open_for_read_seekable(self) -> BinaryIO:
        """The object's bytes, from a stream that answers ``seek`` and ``tell``.

        A parquet file puts its footer at the end, so a reader seeks to the end before
        it reads anything. An adapter for a remote store may hold this by staging the
        object on local disk as the stream opens.

        Raise ``ObjectNotFoundError`` when there is no object at ``key``.
        """
        ...

    def open_for_write(self) -> AbstractContextManager[BinaryIO]:
        """A stream to write the object through.

        The object changes only when the block exits without an exception. A block that
        raises leaves the object exactly as it was, so a crashed solve never leaves a
        half-written parquet object that reads as a whole one. This is why a write is a
        context manager and a read is not: only a write needs to know how the block
        ended.
        """
        ...

    def exists(self) -> bool:
        """Whether an object sits at ``key``. Must be side-effect free."""
        ...

    def discard(self) -> None:
        """Remove the object. Raise nothing when there is none."""
        ...


class ObjectStoreFactory(Protocol):
    def build_store(self, key: ObjectKey) -> ObjectStore:
        """A store for one object, whether or not that object exists yet."""
        ...

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        """Every key at or below ``prefix``, in lexical order.

        Match on a whole segment and never on characters: ``run/21`` is not under
        ``run/2``. Listing belongs here because a store that serves one object cannot
        answer a question about a second one.
        """
        ...
