"""The port's central promise, as a type rather than a sentence."""

from __future__ import annotations

import io
from pathlib import Path

from tz_ps_ports import SeekableBinaryStream, WritableBinaryStream


def test_a_bytes_buffer_is_one() -> None:
    assert isinstance(io.BytesIO(b"x"), SeekableBinaryStream)


def test_an_open_file_is_one(tmp_path: Path) -> None:
    written = tmp_path / "series.parquet"
    written.write_bytes(b"x")

    with written.open("rb") as stream:
        assert isinstance(stream, SeekableBinaryStream)


def test_a_stream_missing_seek_is_not_one() -> None:
    class WriteOnlySink:
        def read(self, size: int = -1, /) -> bytes: ...  # type: ignore[empty-body]
        def tell(self) -> int: ...  # type: ignore[empty-body]
        def close(self) -> None: ...
        def __enter__(self) -> WriteOnlySink: ...  # type: ignore[empty-body]
        def __exit__(self, *unused: object) -> None: ...

    assert not isinstance(WriteOnlySink(), SeekableBinaryStream)


def test_a_caller_may_close_a_stream_with_a_with_block() -> None:
    """The conformance suite and `StoredObjectFileSystem.info` both do this, and mypy
    rejects it on a Protocol declaring no `__enter__`."""
    with io.BytesIO(b"parquet") as stream:
        assert stream.read() == b"parquet"


def test_a_bytes_buffer_is_also_a_writable_stream() -> None:
    assert isinstance(io.BytesIO(), WritableBinaryStream)


def test_a_stream_missing_write_is_not_a_writable_one() -> None:
    class ReadOnlySource:
        def read(self, size: int = -1, /) -> bytes: ...  # type: ignore[empty-body]
        def seek(self, offset: int, whence: int = 0, /) -> int: ...  # type: ignore[empty-body]
        def tell(self) -> int: ...  # type: ignore[empty-body]
        def close(self) -> None: ...
        def __enter__(self) -> ReadOnlySource: ...  # type: ignore[empty-body]
        def __exit__(self, *unused: object) -> None: ...

    assert not isinstance(ReadOnlySource(), WritableBinaryStream)
