"""The file moves a JSON project rename makes, in a module that imports neither adapter.

Every step is safe to repeat from wherever an earlier attempt stopped, because the
intent written first is rolled forward by the next construction.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, TypeAdapter, ValidationError
from tz_ps_models import ProjectAlias

from tz_ps_datawarehouse.adapters.outbound._paths import (
    SERIES_DIRECTORY,
    build_network_record_path,
    build_project_aliases_path,
    build_project_record_path,
    build_rename_intent_path,
    build_series_directory,
    list_network_record_paths,
    list_rename_intent_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
)
from tz_ps_datawarehouse.adapters.outbound.stored_network import SERIES_KEY, StoredNetwork
from tz_ps_datawarehouse.errors import CorruptRecordError

_ALIASES = TypeAdapter(list[ProjectAlias])


class RenameIntent(BaseModel):
    """``description`` is None to keep the project's own, so a rename rolled forward
    writes the description its caller asked for."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    old: str
    new: str
    renamed_at: datetime
    description: str | None = None


@contextmanager
def hold_both_projects(root: Path, old: str, new: str) -> Iterator[None]:
    """Ordered by record path, so a concurrent rename the other way cannot deadlock."""
    paths = sorted({build_project_record_path(root, old), build_project_record_path(root, new)})
    with ExitStack() as held:
        for path in paths:
            held.enter_context(record_lock(path))
        yield


@contextmanager
def hold_every_network_and_the_aliases(root: Path, old: str) -> Iterator[list[Path]]:
    """Every network record of ``old`` still to move, with its lock held, sorted by path.

    Call under ``hold_both_projects``: a network is added under its project's lock, so
    none can arrive once the listing below is taken.
    """
    listed = list_network_record_paths(root, old)
    with ExitStack() as held:
        for path in listed:
            held.enter_context(record_lock(path))
        held.enter_context(record_lock(build_project_aliases_path(root)))
        yield [path for path in listed if path.exists()]


def write_intent(root: Path, intent: RenameIntent) -> None:
    write_atomically(
        build_rename_intent_path(root, intent.old), intent.model_dump_json(indent=2) + "\n"
    )


def find_intent(root: Path, old: str) -> RenameIntent | None:
    path = build_rename_intent_path(root, old)
    with record_lock_if_present(path) as found:
        return _read_intent(path) if found else None


def list_intents(root: Path) -> list[RenameIntent]:
    """Read with no project lock held, so a caller finishing one takes the locks and then
    asks ``find_intent`` again: another process may have finished it in between."""
    return [_read_intent(path) for path in list_rename_intent_paths(root)]


def _read_intent(path: Path) -> RenameIntent:
    with record_lock(path):
        try:
            return RenameIntent.model_validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, OSError) as unreadable:
            raise CorruptRecordError(path) from unreadable


def clear_intent(root: Path, intent: RenameIntent) -> None:
    path = build_rename_intent_path(root, intent.old)
    with record_lock(path):
        path.unlink(missing_ok=True)


def read_network_payloads(paths: list[Path]) -> list[dict[str, Any]]:
    """Every document the rename will rewrite, read before its intent is written, so a
    record it cannot read refuses the rename rather than stopping it halfway."""
    payloads = [StoredNetwork.payload_in(path) for path in paths]
    for path, payload in zip(paths, payloads, strict=True):
        network = payload.get("network")
        if not (isinstance(network, dict) and isinstance(network.get("name"), str)):
            raise CorruptRecordError(path)
    return payloads


def move_network(root: Path, old_path: Path, payload: dict[str, Any], new_project: str) -> None:
    """The partition directory is moved, never copied, and the document rewritten with
    its mtime put back: that mtime is the version id every run's results are read by.

    The old record's directory stays, holding its lock file, because a directory with a
    handle open inside it cannot be renamed on Windows.
    """
    document = payload["network"]
    new_path = build_network_record_path(root, new_project, document["name"])
    series = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
    source = build_series_directory(old_path, series)
    if source.is_dir():
        new_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, build_series_directory(new_path, series))
    held = old_path.stat()
    moved = {**payload, "network": {**document, "project_name": new_project}}
    with record_lock(new_path):
        write_atomically(new_path, json.dumps(moved, indent=2) + "\n")
        os.utime(new_path, ns=(held.st_atime_ns, held.st_mtime_ns))
    old_path.unlink()


def read_aliases(root: Path) -> list[ProjectAlias]:
    path = build_project_aliases_path(root)
    with record_lock_if_present(path) as found:
        if not found:
            return []
        try:
            return _ALIASES.validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, OSError) as unreadable:
            raise CorruptRecordError(path) from unreadable


def add_alias(root: Path, intent: RenameIntent) -> None:
    """Call under ``hold_every_network_and_the_aliases``. A repeat adds nothing."""
    alias = ProjectAlias(old_name=intent.old, new_name=intent.new, renamed_at=intent.renamed_at)
    aliases = read_aliases(root)
    if alias in aliases:
        return
    write_atomically(
        build_project_aliases_path(root),
        _ALIASES.dump_json([*aliases, alias], indent=2).decode("utf-8") + "\n",
    )
