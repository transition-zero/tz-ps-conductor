"""Every step here is safe to repeat: the next construction rolls a pending intent forward."""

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

from tz_ps_datawarehouse.adapters.outbound._attachments import build_attachments_directory
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_network_record_path,
    build_project_aliases_path,
    build_project_record_path,
    build_rename_intent_path,
    build_run_values_path,
    build_series_directory,
    list_network_record_paths,
    list_rename_intent_paths,
    record_lock,
    record_lock_if_present,
    write_atomically,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    ATTACHMENTS_KEY,
    SERIES_KEY,
    StoredNetwork,
    find_run_values_name,
)
from tz_ps_datawarehouse.errors import CorruptRecordError

_ALIASES = TypeAdapter(list[ProjectAlias])


class RenameIntent(BaseModel):
    """Carries the caller's ``description`` so a rolled-forward rename writes it; None
    keeps the project's own. ``restamped_at`` is the git alias's final stamp, recorded
    once its ref transaction commits, so a rolled-forward restamp writes the same one."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    old: str
    new: str
    renamed_at: datetime
    description: str | None = None
    restamped_at: datetime | None = None

    def build_alias(self) -> ProjectAlias:
        return ProjectAlias(old_name=self.old, new_name=self.new, renamed_at=self.renamed_at)

    def build_restamped_alias(self) -> ProjectAlias:
        if self.restamped_at is None:
            raise RuntimeError(f"the rename of project {self.old!r} recorded no restamp")
        return ProjectAlias(old_name=self.old, new_name=self.new, renamed_at=self.restamped_at)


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
    """Call under ``hold_both_projects``, so no network of ``old`` arrives after the listing."""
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
    return _find_intent_in_file(build_rename_intent_path(root, old))


def list_intents(root: Path) -> list[RenameIntent]:
    """Read with no project lock held: re-read one with ``find_intent`` under the locks,
    since another process may have finished it. Skips an intent finished since the listing."""
    found = [_find_intent_in_file(path) for path in list_rename_intent_paths(root)]
    return [intent for intent in found if intent is not None]


def _find_intent_in_file(path: Path) -> RenameIntent | None:
    with record_lock_if_present(path) as found:
        return _read_intent(path) if found else None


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
    """Read before the intent is written, so an unreadable record refuses the rename
    rather than stopping it halfway."""
    payloads = [StoredNetwork.payload_in(path) for path in paths]
    for path, payload in zip(paths, payloads, strict=True):
        network = payload.get("network")
        if not (isinstance(network, dict) and isinstance(network.get("name"), str)):
            raise CorruptRecordError(path)
    return payloads


def move_network(root: Path, old_path: Path, payload: dict[str, Any], new_project: str) -> None:
    """Renames the document in place and then moves it in one rename, so no stop leaves
    the network under both projects, where an edit to either would be lost. Puts the
    document's mtime back: it is the version id of a record written before version
    tokens, and the git mirror's publish marker records it. Leaves the old directory,
    which holds its lock file, because Windows cannot rename it."""
    document = payload["network"]
    new_path = build_network_record_path(root, new_project, document["name"])
    series = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
    new_path.parent.mkdir(parents=True, exist_ok=True)
    _move_directory(build_series_directory(old_path, series), new_path)
    if (attachments := payload.get(ATTACHMENTS_KEY)) is not None:
        _move_directory(build_attachments_directory(old_path, attachments), new_path)
    run_values = find_run_values_name(payload)
    if run_values is not None and build_run_values_path(old_path, run_values).is_file():
        os.replace(
            build_run_values_path(old_path, run_values),
            build_run_values_path(new_path, run_values),
        )
    held = old_path.stat()
    moved = {**payload, "network": {**document, "project_name": new_project}}
    write_atomically(old_path, json.dumps(moved, indent=2) + "\n")
    os.utime(old_path, ns=(held.st_atime_ns, held.st_mtime_ns))
    with record_lock(new_path):
        os.replace(old_path, new_path)


def _move_directory(source: Path, new_path: Path) -> None:
    """Moved already when a rename runs again."""
    if source.is_dir():
        new_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, new_path.parent / source.name)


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
    """Call under ``hold_every_network_and_the_aliases``."""
    alias = intent.build_alias()
    aliases = read_aliases(root)
    if alias in aliases:
        return
    _write_aliases(root, [*aliases, alias])


def replace_alias(root: Path, written: ProjectAlias, replacement: ProjectAlias) -> None:
    """Call holding the alias lock."""
    _write_aliases(root, [replacement if each == written else each for each in read_aliases(root)])


def _write_aliases(root: Path, aliases: list[ProjectAlias]) -> None:
    write_atomically(
        build_project_aliases_path(root),
        _ALIASES.dump_json(aliases, indent=2).decode("utf-8") + "\n",
    )
