"""Where a version's attachments sit: blobs under ``attachments/`` in a git version's
tree, and files in a directory beside a JSON record's document, which names it.

A JSON save writes a fresh directory and then the document naming it, as it does for
series partitions, so a failed save leaves the previous document naming the previous
attachments."""

from __future__ import annotations

import logging
import shutil
from collections.abc import Callable, Mapping
from pathlib import Path
from uuid import uuid4

from tz_ps_models import NetworkKey

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.errors import AttachmentsTooLargeError, CorruptRecordError

logger = logging.getLogger(__name__)

ATTACHMENTS_DIRECTORY = "attachments"


def validate_attachments_within_cap(
    key: NetworkKey,
    attachments: Mapping[str, bytes],
    cap_bytes: int,
    is_unchanged: Callable[[], bool] = lambda: False,
) -> None:
    """``is_unchanged`` says whether the parent version holds the same attachments, and is
    asked only over the cap, so a lowered cap never refuses a save that changes none."""
    total = sum(len(data) for data in attachments.values())
    if total > cap_bytes and not is_unchanged():
        raise_logged(logger, AttachmentsTooLargeError(key, total, cap_bytes))


def build_attachments_directory(record: Path, name: object) -> Path:
    """One path component, so a name a tampered record carries cannot reach outside the
    record's own directory."""
    if (
        not isinstance(name, str)
        or not name.startswith(ATTACHMENTS_DIRECTORY)
        or name != Path(name).name
    ):
        raise ValueError(f"{name!r} does not name an attachments directory")
    return record.parent / name


def write_fresh_attachments(record: Path, attachments: Mapping[str, bytes]) -> str | None:
    if not attachments:
        return None
    name = _build_fresh_name()
    directory = build_attachments_directory(record, name)
    for attachment, data in attachments.items():
        path = directory / attachment
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return name


def copy_fresh_attachments(record: Path, source: Path | None) -> str | None:
    if source is None:
        return None
    name = _build_fresh_name()
    shutil.copytree(source, build_attachments_directory(record, name))
    return name


def read_attachment_files(record: Path, name: object) -> dict[str, bytes]:
    if name is None:
        return {}
    directory = build_attachments_directory(record, name)
    if not directory.is_dir():
        raise_logged(logger, CorruptRecordError(record))
    return {
        path.relative_to(directory).as_posix(): path.read_bytes()
        for path in sorted(directory.rglob("*"))
        if path.is_file()
    }


def discard_attachments_except(record: Path, keep: str | None) -> None:
    """Called only once the document naming ``keep`` is on disk."""
    for directory in record.parent.glob(f"{ATTACHMENTS_DIRECTORY}*"):
        if directory.is_dir() and directory.name != keep:
            shutil.rmtree(directory, ignore_errors=True)


def _build_fresh_name() -> str:
    return f"{ATTACHMENTS_DIRECTORY}-{uuid4().hex}"
