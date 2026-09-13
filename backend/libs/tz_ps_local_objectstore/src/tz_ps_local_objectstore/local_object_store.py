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

_PART_NAME = re.compile(r"\.[0-9a-f]{32}\.part\Z")


class LocalObjectStore:
    def __init__(self, root: Path) -> None:
        self._root = root
        self._resolved_root = root.resolve()

    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream:
        try:
            return self._build_path_for(key).open("rb")
        except (FileNotFoundError, NotADirectoryError, IsADirectoryError) as reason:
            raise ObjectNotFoundError(key) from reason

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        path = self._build_path_for(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(f"{path.name}.{uuid4().hex}{_PART_SUFFIX}")
        try:
            with part.open("wb") as stream:
                yield stream
            os.replace(part, path)
        finally:
            part.unlink(missing_ok=True)

    def exists(self, key: ObjectKey) -> bool:
        return self._build_path_for(key).is_file()

    def discard(self, key: ObjectKey) -> None:
        path = self._build_path_for(key)
        if not path.is_file():
            return
        path.unlink(missing_ok=True)
        self._discard_the_directories_it_emptied(path, key.count(_SEPARATOR))

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        yield from sorted(self._iterate_keys_below(self._build_path_for(prefix)))

    def _build_path_for(self, key: ObjectKey) -> Path:
        path = self._root.joinpath(*key.split(_SEPARATOR))
        self._validate_key_resolves_under_the_root(key, path)
        return path

    def _validate_key_resolves_under_the_root(self, key: ObjectKey, path: Path) -> None:
        if not path.resolve().is_relative_to(self._resolved_root):
            raise ValueError(f"object key {str(key)!r} resolves outside the store root")

    def _iterate_keys_below(self, path: Path) -> Iterator[ObjectKey]:
        if path.is_file():
            if _is_a_listable_file(path):
                yield self._build_key_for(path)
            return
        for each in path.rglob("*"):
            if each.is_file() and _is_a_listable_file(each):
                yield self._build_key_for(each)

    def _build_key_for(self, path: Path) -> ObjectKey:
        return ObjectKey(path.relative_to(self._root).as_posix())

    def _discard_the_directories_it_emptied(self, path: Path, depth: int) -> None:
        """``depth`` holds the directories between the root and the object, never the root."""
        for directory in path.parents[:depth]:
            try:
                directory.rmdir()
            except OSError:
                return


def _is_a_listable_file(path: Path) -> bool:
    """A part file is a write in flight, and a symbolic link is a key a read would refuse."""
    return not _PART_NAME.search(path.name) and not path.is_symlink()
