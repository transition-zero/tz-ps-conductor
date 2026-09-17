"""The stream fsspec writes through, shared by both filesystems here."""

from __future__ import annotations

import io
from contextlib import AbstractContextManager
from typing import Any, cast

from tz_ps_ports import WritableBinaryStream


class _WriteThroughStream(io.RawIOBase):
    """fsspec calls ``write`` on whatever ``_open`` answers, and ``open_for_write`` answers
    a context manager, so closing this is what commits the object.

    ``WritableBinaryStream`` promises no ``seek`` and no ``tell``, so the two casts below
    hold for the buffer an adapter gives out and not for the port.
    """

    def __init__(self, writing: AbstractContextManager[WritableBinaryStream]) -> None:
        self._writing = writing
        self._stream = writing.__enter__()

    def writable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        return self._stream.write(data)

    def seek(self, offset: int, whence: int = 0) -> int:
        return cast(io.IOBase, self._stream).seek(offset, whence)

    def tell(self) -> int:
        return cast(io.IOBase, self._stream).tell()

    def close(self) -> None:
        if not self.closed:
            try:
                self._writing.__exit__(None, None, None)
            finally:
                super().close()
