"""Filesystem-path helpers shared by the JSON warehouse adapters.

Project and network names become path segments, so every name is escaped on
the way to disk and unescaped on the way back rather than being refused: the
warehouse Protocol accepts any name a NamedModel accepts, and it is this
adapter's job to store it, whatever the filesystem underneath allows.

The escaping is deliberately total, not best-effort. Nothing outside
``[a-z0-9._ -]`` survives literally, which buys four things at once: no path
separator or ``..`` can traverse, no Windows-reserved character or device name
can appear, no uppercase letter can reach a case-insensitive filesystem and
collide with a differently-cased sibling, and no non-ASCII byte can be
re-normalised by APFS behind our back.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import NoReturn

from tz_ps_models import ProjectModel

from tz_ps_datawarehouse.errors import UndecodableSegmentError, UnstorableNameError

logger = logging.getLogger(__name__)

_LOWERCASE_LETTERS = frozenset("abcdefghijklmnopqrstuvwxyz")

_HEX_DIGITS = frozenset("0123456789abcdef")

_LITERAL_CHARACTERS = _LOWERCASE_LETTERS | frozenset("0123456789-_. ")
"""Kept as-is by the encoder; everything else becomes an escape."""

_BYTE_ESCAPE = "%"
_UPPERCASE_ESCAPE = "!"

_RESERVED_DEVICE_NAMES = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{digit}" for digit in "123456789"}
    | {f"lpt{digit}" for digit in "123456789"}
)
"""Windows resolves these to devices rather than files, whatever the extension."""

_TRAILING_ESCAPES = (".", " ")
"""Windows strips these from the end of a name, so "foo." would open "foo"."""

_NAME_MAX = 255
"""ext4, APFS and NTFS alike cap a single path component here."""

_LONGEST_SUFFIX = ".json.tmp"
"""The adapters append ".json"; atomic_write appends ".tmp" on top of that, so
the temp file — not the final one — is what has to fit.
"""

_MAX_SEGMENT_LENGTH = _NAME_MAX - len(_LONGEST_SUFFIX)

_locks_guard = threading.Lock()
_write_locks: dict[Path, threading.Lock] = {}

_UNASSIGNED_PROJECT_SEGMENT = "!-unassigned"
"""The on-disk segment for the "" (unassigned) project.

Unreachable by the encoder, so no real project name can collide with it:
``!`` is only ever emitted followed by a lowercase letter.
"""


def log_and_raise(target_logger: logging.Logger, exc: Exception) -> NoReturn:
    """Log ``exc`` at WARNING on ``target_logger``, then raise it.

    Every domain error the JSON adapters raise goes through this, so
    warehouse "activity" logging can't drift out of sync with what
    actually raises - a new raise site must route through here to get its
    log record for free.
    """
    target_logger.warning("%s", exc)
    raise exc


def project_name(project: str | ProjectModel) -> str:
    """The project name, whether given as a str or a ProjectModel."""
    if isinstance(project, str):
        return project
    if isinstance(project, ProjectModel):
        return project.name
    raise TypeError(f"project must be a str or ProjectModel, not {type(project)}")


def encode_segment(name: str) -> str:
    """``name`` as one path segment, escaped so any filesystem can hold it.

    Raises UnstorableNameError if the escaped form is too long to be a path
    component; every other name encodes.
    """
    encoded = _escape_trailing(_escape_device_name("".join(_escape(c) for c in name)))
    if len(encoded) > _MAX_SEGMENT_LENGTH:
        raise UnstorableNameError(name, len(encoded), _MAX_SEGMENT_LENGTH)
    return encoded


def decode_segment(segment: str) -> str:
    """The name ``encode_segment`` produced ``segment`` from."""
    raw = bytearray()
    index = 0
    while index < len(segment):
        width, decoded = _unescape_at(segment, index)
        raw.extend(decoded)
        index += width
    return raw.decode("utf-8")


def _escape(character: str) -> str:
    if character in _LITERAL_CHARACTERS:
        return character
    if "A" <= character <= "Z":
        return _UPPERCASE_ESCAPE + character.lower()
    return _as_bytes(character)


def _escape_device_name(encoded: str) -> str:
    """Escape the first character of a name Windows would open as a device."""
    if encoded.split(".")[0] not in _RESERVED_DEVICE_NAMES:
        return encoded
    return _as_bytes(encoded[0]) + encoded[1:]


def _escape_trailing(encoded: str) -> str:
    """Escape a trailing "." or " ", which also defuses "." and ".."."""
    if not encoded.endswith(_TRAILING_ESCAPES):
        return encoded
    return encoded[:-1] + _as_bytes(encoded[-1])


def _as_bytes(character: str) -> str:
    return "".join(f"{_BYTE_ESCAPE}{byte:02x}" for byte in character.encode("utf-8"))


def _unescape_at(segment: str, index: int) -> tuple[int, bytes]:
    """How many characters the escape at ``index`` spans, and what it means."""
    character = segment[index]
    if character == _BYTE_ESCAPE:
        return 3, _escaped_byte(segment, index)
    if character == _UPPERCASE_ESCAPE:
        return 2, _escaped_uppercase(segment, index)
    return 1, character.encode("utf-8")


def _escaped_byte(segment: str, index: int) -> bytes:
    # int(x, 16) would accept " c" and "-1", turning a foreign filename into a
    # silently corrupted name rather than an error.
    digits = segment[index + 1 : index + 3]
    if len(digits) != 2 or not _HEX_DIGITS.issuperset(digits):
        raise UndecodableSegmentError(segment, index)
    return bytes([int(digits, 16)])


def _escaped_uppercase(segment: str, index: int) -> bytes:
    letter = segment[index + 1 : index + 2]
    if letter not in _LOWERCASE_LETTERS:
        raise UndecodableSegmentError(segment, index)
    return letter.upper().encode("utf-8")


def project_segment(name: str) -> str:
    """The on-disk path segment for a project name.

    "" is the reserved "unassigned" project, which has no encodable segment
    of its own, so a fixed unreachable one stands in for it.
    """
    if name == "":
        return _UNASSIGNED_PROJECT_SEGMENT
    return encode_segment(name)


def project_name_from_segment(segment: str) -> str:
    """The reverse of ``project_segment``: an on-disk directory or file name
    back to its logical project name.
    """
    if segment == _UNASSIGNED_PROJECT_SEGMENT:
        return ""
    return decode_segment(segment)


def _lock_for(path: Path) -> threading.Lock:
    """The lock guarding writes to ``path``, creating one on first use.

    Keyed by the resolved (absolute, symlink-free) path, so two different
    string/relative spellings of the same file share one lock.
    """
    resolved = path.resolve()
    with _locks_guard:
        lock = _write_locks.get(resolved)
        if lock is None:
            lock = threading.Lock()
            _write_locks[resolved] = lock
        return lock


def atomic_write(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` atomically: a sibling temp file, then a rename.

    Guards against a crash mid-write leaving a truncated/corrupt JSON file
    behind - `Path.replace` is an atomic rename on POSIX and Windows.

    Thread-safe within this process: a per-path lock serializes writes to
    the same path (they share a fixed temp filename, so two threads writing
    it concurrently could otherwise corrupt each other's temp file) while
    writes to different paths proceed independently. Not safe across
    separate OS processes - there's no cross-process file lock here, so two
    processes writing the same path concurrently can still race (last
    rename wins).
    """
    with _lock_for(path):
        logger.debug("acquired write lock for %s", path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(path.name + ".tmp")
        # newline="\n" or Windows would store CRLF, making the same warehouse
        # byte-different across platforms.
        tmp_path.write_text(text, encoding="utf-8", newline="\n")
        tmp_path.replace(path)
        logger.debug("wrote %s (%d bytes)", path, len(text.encode("utf-8")))
