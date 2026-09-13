"""The stream type every object store read and write answers."""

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
