"""The stream fsspec writes through, shared by both filesystems here."""

from __future__ import annotations

import io
from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import Any, cast, override

from tz_ps_ports import WritableBinaryStream


class _WriteThroughStream(io.RawIOBase):
    """fsspec calls ``write`` on whatever ``_open`` answers, and ``open_for_write`` answers
    a context manager, so closing this is what commits the object.

    ``WritableBinaryStream`` promises no ``seek`` and no ``tell``, so this reports what the
    stream it wraps can do rather than what fsspec may ask for. A streaming upload to a
    remote store answers ``False`` and the two methods below refuse, which is the failure
    the port intends; a local file answers ``True`` and they pass through.
    """

    def __init__(
        self,
        writing: AbstractContextManager[WritableBinaryStream],
        on_close: Callable[[], None] | None = None,
    ) -> None:
        self._writing = writing
        # Taken up only once the stream is open, because a caller releases a write that
        # never opened, and this object is finalised and closed after that.
        self._on_close: Callable[[], None] | None = None
        self._stream = writing.__enter__()
        self._on_close = on_close

    @override
    def writable(self) -> bool:
        return True

    @override
    def seekable(self) -> bool:
        answer = getattr(self._stream, "seekable", None)
        return bool(answer()) if callable(answer) else False

    def write(self, data: Any) -> int:
        return self._stream.write(data)

    @override
    def seek(self, offset: int, whence: int = 0) -> int:
        return self._get_seekable_stream().seek(offset, whence)

    @override
    def tell(self) -> int:
        return self._get_seekable_stream().tell()

    def _get_seekable_stream(self) -> io.IOBase:
        if not self.seekable():
            raise io.UnsupportedOperation("this object store's write stream cannot seek")
        return cast(io.IOBase, self._stream)

    @override
    def close(self) -> None:
        if not self.closed:
            try:
                self._writing.__exit__(None, None, None)
            finally:
                try:
                    if self._on_close is not None:
                        self._on_close()
                finally:
                    super().close()
