"""Filesystem-path helpers shared by the JSON warehouse adapters.

Names become filenames through a lossy slug, so a filename cannot be turned
back into a name — ``list()`` reads names out of each file's body instead.
The digest appended to every slug makes a collision between two names
collision-resistant rather than impossible, and it is also why no name needs
refusing: nothing is reserved, too long, or illegal once a segment always
ends in "-" followed by hex.
"""

from __future__ import annotations

import hashlib
import logging
import threading
from pathlib import Path
from typing import NoReturn

from tz_ps_models import ProjectModel

logger = logging.getLogger(__name__)

_SLUG_CHARACTERS = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-_")
"""Kept as-is in a slug; every other character becomes an underscore.

No "." — Win32 resolves a device name from the text before the FIRST dot, so a
slug free of dots is what keeps "con.baseline" from opening the console.
"""

_HASH_LENGTH = 12
"""Hex characters of the name digest. 48 bits: collision-resistant, not
injective. ``create``/``_insert`` check the path first, so a colliding create
raises AlreadyExists; ``update``/``get``/``delete`` do not, and would silently
act on the other colliding name.
"""

_NAME_MAX = 255
"""ext4, APFS and NTFS alike cap a single path component here."""

_LONGEST_SUFFIX = ".json.tmp"
"""The adapters append ".json"; atomic_write appends ".tmp" on top of that, so
the temp file — not the final one — is what has to fit.
"""

_MAX_SLUG_LENGTH = _NAME_MAX - len(_LONGEST_SUFFIX) - _HASH_LENGTH - 1

_locks_guard = threading.Lock()
_write_locks: dict[Path, threading.Lock] = {}

_UNASSIGNED_PROJECT_SEGMENT = "_unassigned"
"""The on-disk segment for the "" (unassigned) project.

Unreachable by the encoder, which always ends a segment with "-" followed by
_HASH_LENGTH hex characters.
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
    """``name`` as one path segment: a readable lowercase slug, plus a digest
    of the exact name so two names sharing a slug are collision-resistant
    against sharing a file, though not immune to it.

    One-way. The digest is also why the segment can never be "." or "..", end
    in a dot or space, or match a Windows device name.
    """
    slug = "".join(_slug_character(character) for character in name)
    return f"{slug[:_MAX_SLUG_LENGTH]}-{_digest(name)}"


def _slug_character(character: str) -> str:
    lowered = character.lower()
    return lowered if lowered in _SLUG_CHARACTERS else "_"


def _digest(name: str) -> str:
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:_HASH_LENGTH]


def project_segment(name: str) -> str:
    """The on-disk path segment for a project name.

    "" is the reserved "unassigned" project, which has no slug of its own, so
    a fixed unreachable segment stands in for it.
    """
    if name == "":
        return _UNASSIGNED_PROJECT_SEGMENT
    return encode_segment(name)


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
