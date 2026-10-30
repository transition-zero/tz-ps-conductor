"""A series patch body, split into one line of JSON for each series it names.

The body is read in the chunks it arrives in and never held whole: the buffer holds one
series and the chunk after it. Only the structure is read here. Each series' values are
copied out as the text the body spelled them in, so no number becomes a Python object, and
DuckDB parses them from the line.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator

from tz_ps_models import NetworkKey

from tz_ps_composer.errors import MalformedSeriesChangeError

_WHITESPACE = frozenset(b" \t\n\r")

_STRING = re.compile(rb'"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"')

_NESTING_OR_QUOTE = re.compile(rb'[\[\]{}"]')

_NUMBER_TEXT = b"0123456789eE+-., \t\n\r"
"""Every byte a JSON number, a comma or whitespace can hold."""

_OPENERS = frozenset(b"[{")

_NULL = b"null"

_DISCARD_BYTES = 64 * 1024
"""How much read text the buffer keeps before it drops it, so a drop is rare and cheap."""


class _MalformedBodyError(Exception):
    pass


def iterate_series_lines(key: NetworkKey, chunks: Iterable[bytes]) -> Iterator[bytes]:
    """``{"t": url token, "a": attribute, "c": component name, "n": values}``, ending in a
    newline, for each series of a ``{url token: {attribute: {component name: values}}}``
    body, in body order. A series the body names twice gives two lines.

    The values are under ``"n"`` when their text holds nothing but numbers, so DuckDB can
    read them straight into ``DOUBLE[]``, and under ``"v"`` otherwise: ``null``, a string
    or a nested value, which DuckDB checks one value at a time. A line break between values
    becomes a space, so each line holds one series.

    Raises MalformedSeriesChangeError when the body is not an object of that shape, or a
    series is neither an array nor null. Whether the values are numbers is left to DuckDB.
    """
    reader = _BodyReader(chunks)
    try:
        reader.validate_object_start("the body")
        for url_token in reader.iterate_keys():
            reader.validate_object_start(f"the url token {url_token.decode('utf-8', 'replace')}")
            for attribute in reader.iterate_keys():
                reader.validate_object_start(
                    f"the attribute {attribute.decode('utf-8', 'replace')}"
                )
                for component_name in reader.iterate_keys():
                    values, is_numbers_alone = reader.read_series_values()
                    yield _build_line(
                        url_token, attribute, component_name, values, is_numbers_alone
                    )
        reader.validate_end()
    except _MalformedBodyError as malformed:
        raise MalformedSeriesChangeError(key, str(malformed)) from None


def _build_line(
    url_token: bytes,
    attribute: bytes,
    component_name: bytes,
    values: bytes,
    is_numbers_alone: bool,
) -> bytes:
    """A string's raw line break is refused before this, so each one left is whitespace."""
    values_key = b',"n":' if is_numbers_alone else b',"v":'
    one_line = values
    if b"\n" in one_line or b"\r" in one_line:
        one_line = one_line.replace(b"\n", b" ").replace(b"\r", b" ")
    line = b"".join(
        (b'{"t":', url_token, b',"a":', attribute, b',"c":', component_name, values_key)
    )
    try:
        (line if is_numbers_alone else line + one_line).decode("utf-8")
    except UnicodeDecodeError:
        raise _MalformedBodyError("the body is not UTF-8") from None
    return line + one_line + b"}\n"


class _BodyReader:
    """Offsets into ``_buffer`` stay valid while a value is read, because only
    ``_discard_read_text``, called between values, removes text from its front."""

    def __init__(self, chunks: Iterable[bytes]) -> None:
        self._chunks = iter(chunks)
        self._buffer = bytearray()
        self._position = 0

    def validate_object_start(self, holder: str) -> None:
        if self._find_next_byte() != ord("{"):
            raise _MalformedBodyError(f"{holder} is not a JSON object")
        self._position += 1

    def iterate_keys(self) -> Iterator[bytes]:
        """Each key as its JSON string text, quotes included. The caller reads the key's
        value before asking for the next key."""
        if self._find_next_byte() == ord("}"):
            self._position += 1
            return
        while True:
            yield self._read_key()
            following = self._find_next_byte()
            self._position += 1
            if following == ord("}"):
                return
            if following is None:
                raise _MalformedBodyError("the body ends inside an object")
            if following != ord(","):
                raise _MalformedBodyError("an object's entries are not separated by commas")

    def read_series_values(self) -> tuple[bytes, bool]:
        """The array's text as the body spelled it, or ``null``, and whether it holds
        numbers alone."""
        self._discard_read_text()
        first = self._find_next_byte()
        if first == ord("n"):
            self._read_ahead(len(_NULL))
            if self._buffer[self._position : self._position + len(_NULL)] == _NULL:
                self._position += len(_NULL)
                return _NULL, False
        if first != ord("["):
            raise _MalformedBodyError("a series is not an array of values or null")
        start = self._position
        end = self._find_numbers_end(start)
        is_numbers_alone = end is not None
        self._position = end if end is not None else self._read_nesting_end(start)
        return bytes(self._buffer[start : self._position]), is_numbers_alone

    def _find_numbers_end(self, start: int) -> int | None:
        """The offset after the array at ``start`` when it holds numbers alone, which is
        when nothing but number text comes before its first closing bracket."""
        scan = start + 1
        while (close := self._buffer.find(b"]", scan)) < 0:
            scan = len(self._buffer)
            if not self._read_next_chunk():
                raise _MalformedBodyError("a series is not closed")
        if self._buffer[start + 1 : close].translate(None, _NUMBER_TEXT):
            return None
        return close + 1

    def validate_end(self) -> None:
        if self._find_next_byte() is not None:
            raise _MalformedBodyError("the body holds more after its object")

    def _read_key(self) -> bytes:
        if self._find_next_byte() != ord('"'):
            raise _MalformedBodyError("an object's key is not a string")
        start = self._position
        end = self._read_string_end(start)
        key = bytes(self._buffer[start:end])
        if not _STRING.fullmatch(key):
            raise _MalformedBodyError("an object's key is not a JSON string")
        self._position = end
        if self._find_next_byte() != ord(":"):
            raise _MalformedBodyError("an object's key is not followed by a colon")
        self._position += 1
        return key

    def _read_nesting_end(self, start: int) -> int:
        """The offset after the bracket that closes the one at ``start``. A string inside
        is skipped, so a bracket it holds does not count."""
        depth = 0
        scan = start
        while True:
            found = _NESTING_OR_QUOTE.search(self._buffer, scan)
            if found is None:
                scan = len(self._buffer)
                if not self._read_next_chunk():
                    raise _MalformedBodyError("a series is not closed")
                continue
            index = found.start()
            byte = self._buffer[index]
            if byte == ord('"'):
                scan = self._read_string_end(index)
                if not _STRING.fullmatch(self._buffer, index, scan):
                    raise _MalformedBodyError("a series holds a string that is not JSON")
                continue
            depth += 1 if byte in _OPENERS else -1
            scan = index + 1
            if depth == 0:
                return scan

    def _read_string_end(self, start: int) -> int:
        """The offset after the quote that closes the one at ``start``."""
        scan = start + 1
        while True:
            quote = self._buffer.find(b'"', scan)
            if quote < 0:
                scan = len(self._buffer)
                if not self._read_next_chunk():
                    raise _MalformedBodyError("a string is not closed")
                continue
            backslash = quote - 1
            while self._buffer[backslash] == ord("\\"):
                backslash -= 1
            if (quote - 1 - backslash) % 2 == 0:
                return quote + 1
            scan = quote + 1

    def _find_next_byte(self) -> int | None:
        """The next byte that is not whitespace, or None at the end of the body."""
        while True:
            while (
                self._position < len(self._buffer) and self._buffer[self._position] in _WHITESPACE
            ):
                self._position += 1
            if self._position < len(self._buffer):
                return self._buffer[self._position]
            if not self._read_next_chunk():
                return None

    def _read_ahead(self, count: int) -> None:
        while len(self._buffer) - self._position < count and self._read_next_chunk():
            pass

    def _read_next_chunk(self) -> bool:
        for chunk in self._chunks:
            if chunk:
                self._buffer += chunk
                return True
        return False

    def _discard_read_text(self) -> None:
        if self._position >= _DISCARD_BYTES:
            del self._buffer[: self._position]
            self._position = 0
