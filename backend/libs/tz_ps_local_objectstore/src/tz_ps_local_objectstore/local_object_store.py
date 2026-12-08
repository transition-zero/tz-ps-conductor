from __future__ import annotations

import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError, SeekableBinaryStream, WritableBinaryStream

_SEPARATOR = "/"

_PART_SUFFIX = ".part"

_EXTENDED_PREFIX = "\\\\?\\"
_EXTENDED_UNC_PREFIX = "\\\\?\\UNC\\"

_PART_NAME = re.compile(r"\.[0-9a-f]{32}\.part\Z")


class LocalObjectStore:
    """An ObjectStore over a directory on local disk.

    ``root`` must be a directory this process owns exclusively. A key is checked against
    the root before the write, so a principal who can replace a directory under the root
    between that check and the write can redirect it through a symbolic link. The
    no-follow descriptor calls that would close this are not available on Windows, which
    this backend supports, so the precondition carries it instead.

    Two further constraints this cannot hold, and a caller on those platforms must know:
    a case-insensitive filesystem maps two keys differing only in case onto one object,
    and ``os.replace`` on Windows fails while another handle holds the destination open.
    """

    def __init__(self, root: Path) -> None:
        # Resolved once: a relative root would address a different directory after the
        # process changes its working directory.
        self._root = root.resolve()

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        path = self._build_path(key)
        try:
            return path.open("rb")
        except (FileNotFoundError, NotADirectoryError, IsADirectoryError) as reason:
            raise ObjectNotFoundError(key) from reason
        except PermissionError as reason:
            # Windows answers a directory with this where POSIX answers
            # IsADirectoryError. Only a directory at the key is an absence; a denial on
            # a file is the caller's to see.
            if not path.is_dir():
                raise
            raise ObjectNotFoundError(key) from reason

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        path = self._build_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(f"{path.name}.{uuid4().hex}{_PART_SUFFIX}")
        try:
            with part.open("wb") as stream:
                yield stream
            os.replace(part, path)
        finally:
            part.unlink(missing_ok=True)

    def exists(self, key: ObjectKey) -> bool:
        return self._build_path(key).is_file()

    def discard(self, key: ObjectKey) -> None:
        path = self._build_path(key)
        if path.is_file():
            path.unlink(missing_ok=True)
        self._discard_the_writes_in_flight(path)
        self._discard_the_directories_it_emptied(path, key.count(_SEPARATOR))

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        yield from sorted(self._iterate_keys_below(self._build_path(prefix)))

    def _build_path(self, key: ObjectKey) -> Path:
        _validate_key_is_not_shaped_like_a_part_file(key)
        path = self._root.joinpath(*key.split(_SEPARATOR))
        self._validate_key_resolves_under_the_root(key, path)
        return path

    def _validate_key_resolves_under_the_root(self, key: ObjectKey, path: Path) -> None:
        if not self._is_under_the_root(path):
            raise ValueError(f"object key {str(key)!r} resolves outside the store root")

    def _iterate_keys_below(self, path: Path) -> Iterator[ObjectKey]:
        if path.is_file():
            if self._is_listable(path):
                yield self._build_key(path)
            return
        for entry in path.rglob("*"):
            if entry.is_file() and self._is_listable(entry):
                yield self._build_key(entry)

    def _is_listable(self, path: Path) -> bool:
        """A part file is a write in flight. A link out of the root names a key a read
        would refuse, so a listing must not offer it; a link within the root reads."""
        if _PART_NAME.search(path.name):
            return False
        return self._is_under_the_root(path)

    def _is_under_the_root(self, path: Path) -> bool:
        resolved = _remove_extended_prefix(path.resolve())
        return resolved.is_relative_to(_remove_extended_prefix(self._root))

    def _build_key(self, path: Path) -> ObjectKey:
        return ObjectKey(path.relative_to(self._root).as_posix())

    def _discard_the_writes_in_flight(self, path: Path) -> None:
        """A process killed between the write and the rename leaves a part file that no
        listing shows, so a discard of its key is the only thing that can reach it."""
        if not path.parent.is_dir():
            return
        for entry in path.parent.iterdir():
            if entry.name.startswith(f"{path.name}.") and _PART_NAME.search(entry.name):
                entry.unlink(missing_ok=True)

    def _discard_the_directories_it_emptied(self, path: Path, depth: int) -> None:
        """``depth`` holds the directories between the root and the object, never the root."""
        for directory in path.parents[:depth]:
            try:
                directory.rmdir()
            except OSError:
                return


def _remove_extended_prefix(path: Path) -> Path:
    r"""On Windows ``resolve`` leaves ``\\?\`` on a path that is deleted while it resolves,
    and a path with the prefix is never relative to one without it."""
    text = str(path)
    if text.startswith(_EXTENDED_UNC_PREFIX):
        return Path("\\\\" + text.removeprefix(_EXTENDED_UNC_PREFIX))
    return Path(text.removeprefix(_EXTENDED_PREFIX))


def _validate_key_is_not_shaped_like_a_part_file(key: ObjectKey) -> None:
    """``open_for_write`` names its temporary file after the object, so a key of that
    shape would be written and read and never listed."""
    if _PART_NAME.search(key):
        raise ValueError(f"object key {str(key)!r} is shaped like a write in flight")
