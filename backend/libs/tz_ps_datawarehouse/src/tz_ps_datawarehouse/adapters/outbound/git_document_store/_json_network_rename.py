"""Every step here is safe to repeat: a pending intent is rolled forward by the next
construction, and by the next ``add`` or ``rename`` in its project."""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from datetime import datetime
from pathlib import Path

from pydantic import BaseModel, ConfigDict, TypeAdapter, ValidationError
from tz_ps_models import NetworkAlias, NetworkKey

from tz_ps_datawarehouse.adapters.outbound._attachments import build_attachments_directory
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_network_aliases_path,
    build_network_record_path,
    build_network_rename_intent_path,
    build_run_values_path,
    build_series_directory,
    list_network_rename_intent_paths,
    move_directory,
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

_ALIASES = TypeAdapter(list[NetworkAlias])


class NetworkRenameIntent(BaseModel):
    """``restamped_at`` is the git alias's final stamp, recorded once its ref transaction
    commits, so a rolled-forward restamp writes the same one."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    old: str
    new: str
    renamed_at: datetime
    restamped_at: datetime | None = None

    @property
    def old_key(self) -> NetworkKey:
        return NetworkKey(project=self.project, name=self.old)

    @property
    def new_key(self) -> NetworkKey:
        return NetworkKey(project=self.project, name=self.new)

    def build_alias(self) -> NetworkAlias:
        return NetworkAlias(
            project=self.project, old_name=self.old, new_name=self.new, renamed_at=self.renamed_at
        )

    def build_restamped_alias(self) -> NetworkAlias:
        if self.restamped_at is None:
            raise RuntimeError(f"the rename of network {self.old!r} recorded no restamp")
        return self.build_alias().model_copy(update={"renamed_at": self.restamped_at})


@contextmanager
def build_rename_lock(root: Path, project: str, old: str, new: str) -> Iterator[None]:
    """Call under the project lock. Ordered by record path, so a rename the other way
    cannot deadlock."""
    paths = sorted(
        {
            build_network_record_path(root, project, old),
            build_network_record_path(root, project, new),
        }
    )
    with ExitStack() as held:
        for path in paths:
            held.enter_context(record_lock(path))
        held.enter_context(record_lock(build_network_aliases_path(root)))
        yield


def write_intent(root: Path, intent: NetworkRenameIntent) -> None:
    path = build_network_rename_intent_path(root, intent.project, intent.old)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(path, intent.model_dump_json(indent=2) + "\n")


def find_intent(root: Path, project: str, old: str) -> NetworkRenameIntent | None:
    return _find_intent_in_file(build_network_rename_intent_path(root, project, old))


def list_intents(root: Path, project: str | None = None) -> list[NetworkRenameIntent]:
    """Read with no lock held: re-read one with ``find_intent`` under the locks, since
    another process may have finished it. Skips an intent finished since the listing."""
    found = [_find_intent_in_file(path) for path in list_network_rename_intent_paths(root)]
    return [
        intent
        for intent in found
        if intent is not None and (project is None or intent.project == project)
    ]


def _find_intent_in_file(path: Path) -> NetworkRenameIntent | None:
    with record_lock_if_present(path) as found:
        return _read_intent(path) if found else None


def _read_intent(path: Path) -> NetworkRenameIntent:
    with record_lock(path):
        try:
            return NetworkRenameIntent.model_validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, OSError) as unreadable:
            raise CorruptRecordError(path) from unreadable


def discard_intent(root: Path, intent: NetworkRenameIntent) -> None:
    path = build_network_rename_intent_path(root, intent.project, intent.old)
    with record_lock(path):
        path.unlink(missing_ok=True)


def validate_readable(path: Path) -> None:
    """Called before the intent is written, so an unreadable record refuses the rename
    rather than stopping it halfway."""
    network = StoredNetwork.payload_in(path).get("network")
    if not (isinstance(network, dict) and isinstance(network.get("name"), str)):
        raise CorruptRecordError(path)


def _rename_record(root: Path, intent: NetworkRenameIntent) -> None:
    """Call under ``build_rename_lock``. Does nothing once the old record is gone. The
    document is renamed in place and then moved in one rename, so no stop leaves the
    network under both names, where an edit to either would be lost. Keeps the document's
    mtime, as a project rename's move does, and leaves the old directory, which holds its
    lock file."""
    old_path = build_network_record_path(root, intent.project, intent.old)
    if not old_path.exists():
        return
    payload = StoredNetwork.payload_in(old_path)
    new_path = build_network_record_path(root, intent.project, intent.new)
    series = str(payload.get(SERIES_KEY, SERIES_DIRECTORY))
    new_path.parent.mkdir(parents=True, exist_ok=True)
    move_directory(build_series_directory(old_path, series), new_path)
    if (attachments := payload.get(ATTACHMENTS_KEY)) is not None:
        move_directory(build_attachments_directory(old_path, attachments), new_path)
    run_values = find_run_values_name(payload)
    if run_values is not None and build_run_values_path(old_path, run_values).is_file():
        os.replace(
            build_run_values_path(old_path, run_values),
            build_run_values_path(new_path, run_values),
        )
    held = old_path.stat()
    renamed = {**payload, "network": {**payload["network"], "name": intent.new}}
    write_atomically(old_path, json.dumps(renamed, indent=2) + "\n")
    os.utime(old_path, ns=(held.st_atime_ns, held.st_mtime_ns))
    os.replace(old_path, new_path)


def read_aliases(root: Path) -> list[NetworkAlias]:
    path = build_network_aliases_path(root)
    with record_lock_if_present(path) as found:
        if not found:
            return []
        try:
            return _ALIASES.validate_json(path.read_text(encoding="utf-8"))
        except (ValidationError, OSError) as unreadable:
            raise CorruptRecordError(path) from unreadable


def write_alias(root: Path, intent: NetworkRenameIntent) -> None:
    """Call holding the alias lock."""
    alias = intent.build_alias()
    aliases = read_aliases(root)
    if alias in aliases:
        return
    _write_aliases(root, [*aliases, alias])


def update_alias(root: Path, written: NetworkAlias, replacement: NetworkAlias) -> None:
    """Call holding the alias lock."""
    _write_aliases(
        root, [replacement if alias == written else alias for alias in read_aliases(root)]
    )


def _write_aliases(root: Path, aliases: list[NetworkAlias]) -> None:
    write_atomically(
        build_network_aliases_path(root),
        _ALIASES.dump_json(aliases, indent=2).decode("utf-8") + "\n",
    )


def rename_network(root: Path, intent: NetworkRenameIntent) -> None:
    """Call under ``build_rename_lock``."""
    _rename_record(root, intent)
    if build_network_record_path(root, intent.project, intent.new).exists():
        write_alias(root, intent)
    discard_intent(root, intent)
