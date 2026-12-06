"""Imports neither git adapter: construction finishes a pending rename before its mirror
scan, which would read a half-moved mirror as one network deleted and another new.

Every step before the ``update-ref --stdin`` transaction that moves the refs is safe to
repeat. A rename that starts here keeps its intent ref through that transaction and
restamps the alias after it, as a project rename does, so an intent ref names a rename
whose refs have not moved or whose restamp is pending.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

from pydantic import TypeAdapter, ValidationError
from tz_ps_models import NetworkAlias, NetworkKey

from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _json_network_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_network_rename import (
    NetworkRenameIntent,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index_sync import (
    CurrentNetworkIndex,
    NetworkSegments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_aliases_path,
    build_network_record_path,
    encode_project_segment,
    encode_segment,
    holds_views_alone,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import project_lock
from tz_ps_datawarehouse.errors import CorruptRecordError

logger = logging.getLogger(__name__)

ALIASES_REF = f"{_git.REF_ROOT}/network-aliases"
_RENAMES_REF = f"{_git.REF_ROOT}/network-renames/"
_TITLE = "Rename network"
_ALIASES = TypeAdapter(list[NetworkAlias])


def build_intents_prefix(project: str) -> str:
    return f"{_RENAMES_REF}{encode_project_segment(project)}/"


def build_intent_ref(key: NetworkKey) -> str:
    return f"{build_intents_prefix(key.project)}{encode_segment(key.name)}"


def _build_namespace(key: NetworkKey) -> str:
    project, name = encode_project_segment(key.project), encode_segment(key.name)
    return f"{_git.REF_ROOT}/networks/{project}/{name}"


def read_aliases(root: Path) -> list[NetworkAlias]:
    sha = _git.find_ref_sha(root, ALIASES_REF)
    if sha is None:
        return []
    try:
        return _ALIASES.validate_json(_git.read_blob(root, sha))
    except ValidationError as unreadable:
        raise CorruptRecordError(f"{root}@{ALIASES_REF}") from unreadable


def _read_intent(root: Path, sha: str) -> NetworkRenameIntent:
    try:
        return NetworkRenameIntent.model_validate_json(_git.read_blob(root, sha))
    except ValidationError as unreadable:
        raise CorruptRecordError(f"{root}@{sha}") from unreadable


def list_intents(root: Path, project: str | None = None) -> list[NetworkRenameIntent]:
    """Read with no lock held: each is looked up again under its locks."""
    prefix = _RENAMES_REF if project is None else build_intents_prefix(project)
    return [_read_intent(root, sha) for _, sha in _git.list_refs(root, prefix)]


def rename_every_pending_network(
    root: Path, project: str | None = None, *, index: CurrentNetworkIndex
) -> None:
    """Only those in ``project``, when given. Call with no lock held."""
    for listed in list_intents(root, project):
        with (
            project_lock(root, listed.project),
            _json_network_rename.build_rename_lock(root, listed.project, listed.old, listed.new),
        ):
            sha = _git.find_ref_sha(root, build_intent_ref(listed.old_key))
            if sha is None:
                continue
            _rename_or_discard(root, _read_intent(root, sha), sha, index)
        logger.warning(
            "finished the rename of network %r to %r (project %r)",
            listed.old,
            listed.new,
            listed.project,
        )


def _rename_or_discard(
    root: Path, intent: NetworkRenameIntent, intent_sha: str, index: CurrentNetworkIndex
) -> None:
    """Call under the locks ``rename`` takes."""
    old_current = f"{_build_namespace(intent.old_key)}/current"
    new_current = f"{_build_namespace(intent.new_key)}/current"
    refs = _git.read_refs(root, old_current, new_current)
    is_moved = refs.find(old_current) is None and refs.find(new_current) is not None
    if is_moved and intent.build_alias() in read_aliases(root):
        _update_a_stopped_stamp(root, intent, intent_sha)
        return
    if refs.find(old_current) is None or refs.find(new_current) is not None:
        _git.update_refs(root, [_build_intent_deletion(intent, intent_sha)])
        logger.warning(
            "discarded the rename of network %r to %r (project %r)",
            intent.old,
            intent.new,
            intent.project,
        )
        return
    rename(root, intent, index=index, intent_sha=intent_sha)


def rename(
    root: Path,
    intent: NetworkRenameIntent,
    *,
    index: CurrentNetworkIndex,
    intent_sha: str | None = None,
) -> str:
    """Call under the project lock and ``_json_network_rename.build_rename_lock``, with git
    holding ``intent.old_key`` and not ``intent.new_key``. ``intent_sha`` is an intent ref
    already written, for a rename being finished; None starts one. Only a rename that
    starts here restamps: one being finished released its locks when it stopped, so a
    stamp taken now could send to the new name the runs of a network NON_VERSIONED made
    under the old one since. Answers the rename's commit, the new current version."""
    held = _read_record_refs(root, intent.old_key)
    if held.current is None:
        raise RuntimeError(f"git holds no network {intent.old!r} in project {intent.project!r}")
    commit_sha = _commit_the_rename(index.reads, intent, held.current)
    starting = intent_sha is None
    written = _write_the_intent_ref(root, intent) if intent_sha is None else intent_sha
    _json_network_rename.write_intent(root, intent)
    _json_network_rename.rename_network(root, intent)
    _git.update_refs(
        root,
        [
            *_build_network_ref_updates(root, intent, held, commit_sha),
            _build_alias_ref_update(root, intent),
            *([] if starting else [_build_intent_deletion(intent, written)]),
        ],
    )
    _write_the_moved_row(index, intent, commit_sha)
    if starting:
        _update_the_alias_stamp(root, *_record_the_restamp(root, intent, written))
    return commit_sha


def _write_the_moved_row(
    index: CurrentNetworkIndex, intent: NetworkRenameIntent, commit_sha: str
) -> None:
    project = encode_project_segment(intent.project)
    index.delete_network(NetworkSegments(project, encode_segment(intent.old)))
    index.save_network_from_git(NetworkSegments(project, encode_segment(intent.new)), commit_sha)


def _update_a_stopped_stamp(root: Path, intent: NetworkRenameIntent, intent_sha: str) -> None:
    """A stop before the restamp was recorded keeps the first stamp, for the reason
    ``rename`` gives."""
    if intent.restamped_at is None:
        _git.update_refs(root, [_build_intent_deletion(intent, intent_sha)])
        logger.warning("kept the first stamp of the rename of network %r", intent.old)
        return
    _update_the_alias_stamp(root, intent, intent_sha)


def _update_the_alias_stamp(root: Path, intent: NetworkRenameIntent, intent_sha: str) -> None:
    """Call holding the alias lock. A git read takes no lock, so a run can read the old
    name until the ref transaction commits; restamping after it puts every such run
    before ``renamed_at``. The mirror's copy goes first, so a stop between the two leaves
    it for the roll-forward, which writes the recorded ``restamped_at`` to git."""
    written = intent.build_alias()
    restamped = intent.build_restamped_alias()
    _json_network_rename.update_alias(root, written, restamped)
    held = read_aliases(root)
    _git.update_refs(
        root,
        [
            _build_aliases_update(
                root, [restamped if alias == written else alias for alias in held]
            ),
            _build_intent_deletion(intent, intent_sha),
        ],
    )


def _record_the_restamp(
    root: Path, intent: NetworkRenameIntent, intent_sha: str
) -> tuple[NetworkRenameIntent, str]:
    stamped = intent.model_copy(update={"restamped_at": datetime.now(UTC)})
    sha = _git.write_object(root, (stamped.model_dump_json(indent=2) + "\n").encode("utf-8"))
    _git.update_refs(root, [_git.RefUpdate(build_intent_ref(intent.old_key), sha, intent_sha)])
    return stamped, sha


def _read_record_refs(root: Path, key: NetworkKey) -> _git.RecordRefs:
    project_segment = encode_project_segment(key.project)
    held = _git.read_network_refs(root, project_segment)
    return held.get((project_segment, encode_segment(key.name)), _git.RecordRefs())


def _commit_the_rename(reads: _git.CachedReads, intent: NetworkRenameIntent, tip: str) -> str:
    """The tip's tree with its document renamed and the series carried by their sha, so no
    partition is extracted."""
    root = reads.root
    old_entry = f"{encode_segment(intent.old)}.json"
    # The figures the filling job added live in a ref keyed by the old commit, and this
    # makes a new one, so they go into the document the rename writes.
    document = _git.read_document_with_added_figures(
        root, tip, json.loads(reads.read_blob_at_path(tip, old_entry)), reader=reads.reader
    )
    document["name"] = intent.new
    blob_sha = _git.write_object(root, (json.dumps(document, indent=2) + "\n").encode("utf-8"))
    entries = [
        entry
        for entry in _git.list_tree_entries_with_run_values(root, tip)
        if not (entry.kind == "blob" and entry.name.endswith(".json"))
    ]
    entries.append(_git.TreeEntry("100644", "blob", blob_sha, f"{encode_segment(intent.new)}.json"))
    parent = reads.read_commit_metadata(tip)
    return _git.commit_tree(
        root,
        _git.write_tree_from_entries(root, entries),
        tip,
        _TITLE,
        f"from '{intent.old}' to '{intent.new}'",
        parent.version_number + 1,
        status=parent.status,
        identity=reads.read_commit_identity(),
    )


def _write_the_intent_ref(root: Path, intent: NetworkRenameIntent) -> str:
    sha = _git.write_object(root, (intent.model_dump_json(indent=2) + "\n").encode("utf-8"))
    _git.update_refs(root, [_git.RefUpdate(build_intent_ref(intent.old_key), sha, _git.UNBORN)])
    return sha


def _build_intent_deletion(intent: NetworkRenameIntent, intent_sha: str) -> _git.RefUpdate:
    return _git.RefUpdate(build_intent_ref(intent.old_key), _git.UNBORN, intent_sha)


def _build_network_ref_updates(
    root: Path, intent: NetworkRenameIntent, held: _git.RecordRefs, commit_sha: str
) -> list[_git.RefUpdate]:
    old = _build_namespace(intent.old_key)
    new = _build_namespace(intent.new_key)
    versions = [sha for _, sha in held.versions]
    updates = [
        _git.RefUpdate(f"{new}/current", commit_sha, _git.UNBORN),
        *(
            _git.RefUpdate(f"{new}/versions/{sha}", sha, _git.UNBORN)
            for sha in [*versions, commit_sha]
        ),
        _git.RefUpdate(f"{old}/current", _git.UNBORN, str(held.current)),
        *(_git.RefUpdate(ref, _git.UNBORN, sha) for ref, sha in held.versions),
    ]
    if held.mirror is None:
        return updates
    updates.append(_git.RefUpdate(f"{old}/mirror", _git.UNBORN, held.mirror))
    segments = (encode_project_segment(intent.project), encode_segment(intent.old))
    marker = _git.read_published_mirror_markers(root, [(segments, held)]).get(segments)
    moved = build_network_record_path(root, intent.project, intent.new)
    if marker is not None and not holds_views_alone(moved):
        # The mirror file kept its mtime through the move, so a marker in step with the
        # old tip is in step with the rename, and a stale one stays stale for the scans.
        in_step = marker.commit_sha == held.current
        published = _git.write_mirror_publish(
            root, marker.mtime_ns, commit_sha if in_step else marker.commit_sha
        )
        updates.append(_git.RefUpdate(f"{new}/mirror", published, _git.UNBORN))
    return updates


def _build_alias_ref_update(root: Path, intent: NetworkRenameIntent) -> _git.RefUpdate:
    alias = intent.build_alias()
    held = read_aliases(root)
    return _build_aliases_update(root, held if alias in held else [*held, alias])


def _build_aliases_update(root: Path, aliases: list[NetworkAlias]) -> _git.RefUpdate:
    """Guarded on the sha read here, so call it holding the alias lock."""
    expected = _git.find_ref_sha(root, ALIASES_REF) or _git.UNBORN
    blob_sha = _git.write_object(root, _ALIASES.dump_json(aliases, indent=2) + b"\n")
    return _git.RefUpdate(ALIASES_REF, blob_sha, expected)


def import_the_json_aliases(root: Path) -> None:
    """A root renamed under NON_VERSIONED holds those aliases in the mirror alone. Looked
    up with no lock first, because taking one creates the mirror root."""
    if not _json_network_rename.read_aliases(root):
        return
    with record_lock(build_network_aliases_path(root)):
        held = read_aliases(root)
        missing = [alias for alias in _json_network_rename.read_aliases(root) if alias not in held]
        if not missing:
            return
        _git.update_refs(root, [_build_aliases_update(root, [*held, *missing])])
    logger.info("imported %d network alias(es) written outside git", len(missing))
