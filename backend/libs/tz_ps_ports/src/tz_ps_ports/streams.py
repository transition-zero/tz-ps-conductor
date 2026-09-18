"""The stream types an object store read and write answer."""

from __future__ import annotations

from types import TracebackType
from typing import Protocol, runtime_checkable


@runtime_checkable
class SeekableBinaryStream(Protocol):
    """Bytes a reader may jump around in, and close with ``with``.

    A parquet reader jumps to the footer at the end of the object before it reads any
    row group, so a sequential stream closes off every DuckDB route. ``BinaryIO`` does
    not carry this: it lists ``seek`` among its members, so a checker accepts a stream
    that declares the method and raises when a caller uses it.
    """

    def read(self, size: int = -1, /) -> bytes: ...
    def seek(self, offset: int, whence: int = 0, /) -> int: ...
    def tell(self) -> int: ...
    def close(self) -> None: ...
    def __enter__(self) -> SeekableBinaryStream: ...
    def __exit__(
        self,
        kind: type[BaseException] | None,
        value: BaseException | None,
        trace: TracebackType | None,
    ) -> None: ...


@runtime_checkable
class WritableBinaryStream(Protocol):
    """Bytes a caller writes through, and closes with ``with``.

    Separate from ``SeekableBinaryStream`` because a stream opened for reading declares
    ``write`` and raises when it is called, so one Protocol covering both would promise
    at the call site what it cannot deliver.

    It requires no ``seek`` and no ``tell``. DuckDB calls neither when it writes, and a
    streaming upload to a remote store cannot seek backwards without holding the whole
    object in memory, which is what this port exists to avoid.
    """

    def write(self, data: bytes, /) -> int: ...
    def close(self) -> None: ...
    def __enter__(self) -> WritableBinaryStream: ...
    def __exit__(
        self,
        kind: type[BaseException] | None,
        value: BaseException | None,
        trace: TracebackType | None,
    ) -> None: ...
