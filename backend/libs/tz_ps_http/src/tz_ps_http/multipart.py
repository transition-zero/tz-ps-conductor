"""The parts of a ``multipart/form-data`` body, read as the body streams.

Starlette's form parser would spool a file to the system temp directory and only hand
it over once the whole body had arrived, so an import could not be refused for its size
until it had been written in full, somewhere small.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, NoReturn, override

from fastapi.exceptions import RequestValidationError
from python_multipart import MultipartParser
from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import parse_options_header
from tz_ps_models import NulCharacterError, validate_storable_text

if TYPE_CHECKING:
    from python_multipart.multipart import MultipartCallbacks

FORM_MEDIA_TYPE = "multipart/form-data"
MAX_LEADING_PART_BYTES = 16 * 1024**2


@dataclass(frozen=True)
class FilePart:
    file_name: str
    chunks: Iterator[bytes]


@dataclass(frozen=True)
class LeadingAndStreamedParts:
    leading: bytes
    streamed: Iterator[bytes] | None
    """None when the form holds no such part."""


@dataclass
class _Part:
    disposition: bytes = b""
    header_name: bytes = b""
    header_value: bytes = b""
    is_wanted: bool = False


@dataclass
class _FilePartReader:
    field_name: str
    part: _Part = field(default_factory=_Part)
    file_name: str | None = None
    pending: list[bytes] = field(default_factory=list)
    is_finished: bool = False

    def on_part_begin(self) -> None:
        self.part = _Part()

    def on_header_field(self, data: bytes, start: int, end: int) -> None:
        self.part.header_name += data[start:end]

    def on_header_value(self, data: bytes, start: int, end: int) -> None:
        self.part.header_value += data[start:end]

    def on_header_end(self) -> None:
        if self.part.header_name.lower() == b"content-disposition":
            self.part.disposition = self.part.header_value
        self.part.header_name = b""
        self.part.header_value = b""

    def on_headers_finished(self) -> None:
        _, options = parse_options_header(self.part.disposition)
        is_named = options.get(b"name") == self.field_name.encode()
        if is_named and b"filename" in options and self.file_name is None:
            self.part.is_wanted = True
            self.file_name = options[b"filename"].decode("utf-8", errors="replace")

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self.part.is_wanted:
            self.pending.append(data[start:end])

    def on_part_end(self) -> None:
        if self.part.is_wanted:
            self.is_finished = True


@dataclass
class _LeadingAndStreamedReader(_FilePartReader):
    """``field_name`` names the streamed part, which may also be a plain field."""

    leading_name: str = ""
    leading: bytearray | None = None
    is_leading_finished: bool = False
    is_streamed_started: bool = False
    is_reading_leading: bool = False

    @override
    def on_headers_finished(self) -> None:
        _, options = parse_options_header(self.part.disposition)
        name = options.get(b"name")
        if name == self.leading_name.encode() and self.leading is None:
            self.leading = bytearray()
            self.is_reading_leading = True
        elif name == self.field_name.encode() and not self.is_streamed_started:
            if not self.is_leading_finished:
                _raise_invalid_body(
                    ("body", self.field_name),
                    f"the {self.field_name!r} part must come after the {self.leading_name!r} part",
                )
            self.is_streamed_started = True
            self.part.is_wanted = True

    @override
    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self.is_reading_leading:
            assert self.leading is not None
            if len(self.leading) + (end - start) > MAX_LEADING_PART_BYTES:
                _raise_invalid_body(
                    ("body", self.leading_name),
                    f"the {self.leading_name!r} part is larger than {MAX_LEADING_PART_BYTES} bytes",
                )
            self.leading += data[start:end]
        else:
            super().on_part_data(data, start, end)

    @override
    def on_part_end(self) -> None:
        if self.is_reading_leading:
            self.is_reading_leading = False
            self.is_leading_finished = True
        else:
            super().on_part_end()


def open_file_part(body: Iterator[bytes], content_type: str, field_name: str) -> FilePart:
    """Reads the body up to the start of the file part named ``field_name``, and answers
    its name and the rest of its bytes. Every other part is skipped."""
    reader = _FilePartReader(field_name)
    parser = MultipartParser(_read_boundary(content_type), _build_callbacks(reader))
    while reader.file_name is None:
        chunk = next(body, None)
        if chunk is None:
            _raise_invalid_body(
                ("body", field_name), f"a file part named {field_name!r} is required"
            )
        _write(parser, chunk)
    _validate_storable_file_name(reader.file_name, field_name)
    return FilePart(reader.file_name, _iterate_part_bytes(reader, parser, body, "file"))


def open_leading_and_streamed_parts(
    body: Iterator[bytes], content_type: str, leading_name: str, streamed_name: str
) -> LeadingAndStreamedParts:
    """Reads the part named ``leading_name`` whole, then the body up to the start of the
    part named ``streamed_name``, whose bytes are answered as the rest of the body streams.
    Either part may be a file or a plain field. The leading part is required, and the
    streamed part must come after it. Every other part is skipped."""
    reader = _LeadingAndStreamedReader(streamed_name, leading_name=leading_name)
    parser = MultipartParser(_read_boundary(content_type), _build_callbacks(reader))
    while not reader.is_streamed_started:
        chunk = next(body, None)
        if chunk is None:
            break
        _write(parser, chunk)
    if reader.leading is None:
        _raise_invalid_body(("body", leading_name), f"a part named {leading_name!r} is required")
    if not reader.is_leading_finished:
        _raise_invalid_body(("body",), f"the form ends inside its {leading_name!r} part")
    streamed = (
        _iterate_part_bytes(reader, parser, body, repr(streamed_name))
        if reader.is_streamed_started
        else None
    )
    return LeadingAndStreamedParts(bytes(reader.leading), streamed)


def _validate_storable_file_name(file_name: str, field_name: str) -> None:
    try:
        validate_storable_text(file_name)
    except NulCharacterError as refusal:
        _raise_invalid_body(("body", field_name), str(refusal))


def _iterate_part_bytes(
    reader: _FilePartReader, parser: MultipartParser, body: Iterator[bytes], part: str
) -> Iterator[bytes]:
    while True:
        yield from reader.pending
        reader.pending.clear()
        if reader.is_finished:
            return
        chunk = next(body, None)
        if chunk is None:
            _raise_invalid_body(("body",), f"the form ends inside its {part} part")
        _write(parser, chunk)


def _write(parser: MultipartParser, chunk: bytes) -> None:
    try:
        parser.write(chunk)
    except MultipartParseError as malformed:
        _raise_invalid_body(("body",), f"the form cannot be read: {malformed}")


def _read_boundary(content_type: str) -> bytes:
    _, options = parse_options_header(content_type)
    boundary = options.get(b"boundary")
    if not boundary:
        _raise_invalid_body(("body",), "the form's media type names no boundary")
    return boundary


def _build_callbacks(reader: _FilePartReader) -> MultipartCallbacks:
    return {
        "on_part_begin": reader.on_part_begin,
        "on_header_field": reader.on_header_field,
        "on_header_value": reader.on_header_value,
        "on_header_end": reader.on_header_end,
        "on_headers_finished": reader.on_headers_finished,
        "on_part_data": reader.on_part_data,
        "on_part_end": reader.on_part_end,
    }


def _raise_invalid_body(location: tuple[str, ...], message: str) -> NoReturn:
    raise RequestValidationError([{"loc": location, "msg": message, "type": "value_error"}])
