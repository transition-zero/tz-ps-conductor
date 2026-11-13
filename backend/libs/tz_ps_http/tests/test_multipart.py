from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi.exceptions import RequestValidationError
from tz_ps_http.multipart import (
    MAX_LEADING_PART_BYTES,
    open_file_part,
    open_leading_and_streamed_parts,
)

_BOUNDARY = "----tz-boundary"
_CONTENT_TYPE = f"multipart/form-data; boundary={_BOUNDARY}"
_FILE_BYTES = b"\x89HDF\r\n--not-a-boundary\r\n" + bytes(range(256)) * 4


def _build_body(*, with_file: bool = True) -> bytes:
    parts = [
        f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="note"\r\n\r\nskipped\r\n'.encode(),
        f"--{_BOUNDARY}\r\n"
        'Content-Disposition: form-data; name="file"\r\n\r\n'
        "a field with the file's name but no filename\r\n".encode(),
    ]
    if with_file:
        parts.append(
            f"--{_BOUNDARY}\r\n"
            'Content-Disposition: form-data; name="file"; filename="iberia.nc"\r\n'
            "Content-Type: application/x-netcdf\r\n\r\n".encode()
            + _FILE_BYTES
            + b"\r\n"
        )
    parts.append(f"--{_BOUNDARY}--\r\n".encode())
    return b"".join(parts)


def _split(body: bytes, size: int) -> Iterator[bytes]:
    return iter([body[start : start + size] for start in range(0, len(body), size)])


@pytest.mark.parametrize("chunk_size", [1, 2, 7, 64, 1 << 20])
def test_the_file_part_reads_the_same_however_the_body_is_split(chunk_size: int) -> None:
    part = open_file_part(_split(_build_body(), chunk_size), _CONTENT_TYPE, "file")

    assert (part.file_name, b"".join(part.chunks)) == ("iberia.nc", _FILE_BYTES)


def test_a_body_with_no_file_part_is_refused() -> None:
    with pytest.raises(RequestValidationError, match="file part named 'file'"):
        open_file_part(_split(_build_body(with_file=False), 7), _CONTENT_TYPE, "file")


def test_a_body_that_ends_inside_the_file_part_is_refused() -> None:
    body = _build_body()
    truncated = body[: body.index(_FILE_BYTES) + len(_FILE_BYTES) // 2]
    part = open_file_part(_split(truncated, 7), _CONTENT_TYPE, "file")

    with pytest.raises(RequestValidationError, match="ends inside its file part"):
        b"".join(part.chunks)


def test_a_media_type_with_no_boundary_is_refused() -> None:
    with pytest.raises(RequestValidationError, match="names no boundary"):
        open_file_part(_split(_build_body(), 7), "multipart/form-data", "file")


_LEADING_BYTES = b'{"operations": [{"op": "create", "type": "buses", "name": "b"}]}'


def _build_two_part_body() -> bytes:
    return (
        f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="note"\r\n\r\nskipped\r\n'
        f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="batch"\r\n\r\n'.encode()
        + _LEADING_BYTES
        + f'\r\n--{_BOUNDARY}\r\nContent-Disposition: form-data; name="series"; '
        'filename="series.json"\r\n\r\n'.encode()
        + _FILE_BYTES
        + f"\r\n--{_BOUNDARY}--\r\n".encode()
    )


@pytest.mark.parametrize("chunk_size", [1, 2, 7, 64, 1 << 20])
def test_the_leading_and_streamed_parts_read_the_same_however_the_body_is_split(
    chunk_size: int,
) -> None:
    # Arrange
    body = _split(_build_two_part_body(), chunk_size)

    # Act
    parts = open_leading_and_streamed_parts(body, _CONTENT_TYPE, "batch", "series")

    # Assert
    assert parts.streamed is not None
    assert (parts.leading, b"".join(parts.streamed)) == (_LEADING_BYTES, _FILE_BYTES)


def _leading_part(content: bytes) -> bytes:
    return (
        f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="batch"\r\n\r\n'.encode()
        + content
        + b"\r\n"
    )


_SERIES_PART = (
    f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="series"; '
    'filename="series.json"\r\n\r\n'.encode()
    + _FILE_BYTES
    + b"\r\n"
)
_CLOSING = f"--{_BOUNDARY}--\r\n".encode()


@pytest.mark.parametrize("chunk_size", [1, 7, 1 << 20])
def test_a_form_with_no_streamed_part_answers_none(chunk_size: int) -> None:
    # Arrange
    body = _split(_leading_part(_LEADING_BYTES) + _CLOSING, chunk_size)

    # Act
    parts = open_leading_and_streamed_parts(body, _CONTENT_TYPE, "batch", "series")

    # Assert
    assert (parts.leading, parts.streamed) == (_LEADING_BYTES, None)


@pytest.mark.parametrize("chunk_size", [1, 7, 1 << 20])
def test_a_form_that_ends_inside_the_leading_part_is_refused(chunk_size: int) -> None:
    # Arrange
    body = _split(_leading_part(_LEADING_BYTES)[:-30], chunk_size)

    # Act / Assert
    with pytest.raises(RequestValidationError, match="ends inside its 'batch' part"):
        open_leading_and_streamed_parts(body, _CONTENT_TYPE, "batch", "series")


@pytest.mark.parametrize("chunk_size", [1, 7, 1 << 20])
def test_a_streamed_part_before_the_leading_part_is_refused(chunk_size: int) -> None:
    # Arrange
    whole = _SERIES_PART + _leading_part(_LEADING_BYTES) + _CLOSING

    # Act / Assert
    with pytest.raises(RequestValidationError, match="must come after the 'batch' part"):
        open_leading_and_streamed_parts(_split(whole, chunk_size), _CONTENT_TYPE, "batch", "series")


@pytest.mark.parametrize("chunk_size", [7, 1 << 20])
def test_a_form_with_no_leading_part_is_refused(chunk_size: int) -> None:
    # Arrange
    body = _split(_CLOSING, chunk_size)

    # Act / Assert
    with pytest.raises(RequestValidationError, match="part named 'batch' is required"):
        open_leading_and_streamed_parts(body, _CONTENT_TYPE, "batch", "series")


def test_a_leading_part_past_the_size_limit_is_refused() -> None:
    # Arrange
    oversized = b" " * (MAX_LEADING_PART_BYTES + 1)
    body = _split(_leading_part(oversized) + _CLOSING, 1 << 20)

    # Act / Assert
    with pytest.raises(RequestValidationError, match="'batch' part is larger than"):
        open_leading_and_streamed_parts(body, _CONTENT_TYPE, "batch", "series")
