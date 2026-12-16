"""Imports neither git adapter: the network adapter's construction finishes a pending
rename before its mirror scan. Every step before the one ``update-ref --stdin``
transaction is safe to repeat.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator, Sequence
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from pydantic import TypeAdapter, ValidationError
from tz_ps_models import ProjectAlias, ProjectModel, WorkflowRecord

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._stored_project import StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_network_rename,
    _json_rename,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import GitReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_rename import RenameIntent
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index_sync import (
    CurrentNetworkIndex,
    NetworkSegments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    PROJECTS_DIRECTORY,
    build_network_record_path_from_segments,
    build_project_aliases_path,
    build_project_record_path,
    encode_project_segment,
    holds_views_alone,
    list_network_record_paths,
    record_lock,
    rename_views_if_present,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    build_project_current_ref,
    has_json_project,
)
from tz_ps_datawarehouse.errors import CorruptRecordError, ProjectNotFoundError

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (  # noqa: E501
        GitJsonWorkflowWarehouse,
    )

logger = logging.getLogger(__name__)

ALIASES_REF = f"{_git.REF_ROOT}/project-aliases"
_RENAMES_REF = f"{_git.REF_ROOT}/renames/"
_TITLE = "Rename project"
_ALIASES = TypeAdapter(list[ProjectAlias])

_UNCHECKED_MTIME_NS = 0
"""No mirror file holds this mtime, so the forward scan compares the file with the tip
instead of trusting it. For a mirror this rename did not write."""


class _NetworkMove(NamedTuple):
    name_segment: str
    refs: _git.RecordRefs
    commit_sha: str


class NetworkMoves(NamedTuple):
    """``refs`` are what the commits were built from, so a caller holding the locks can
    tell whether they still apply."""

    refs: dict[tuple[str, str], _git.RecordRefs]
    networks: list[_NetworkMove]


class _ProjectMove(NamedTuple):
    tip: str
    mirror: str | None
    commit_sha: str
    stored: StoredProject
    old_stored: StoredProject


def build_git_workflows(root: Path) -> GitJsonWorkflowWarehouse:
    """Built here rather than passed in, as ``ProjectMirror`` builds its own warehouses:
    a rename being rolled forward at construction has no adapter to borrow. The import is
    inside the call because the workflow adapter imports this package's paths."""
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (  # noqa: E501
        GitJsonWorkflowWarehouse,
    )

    # The finisher is a no-op: this warehouse is built inside the roll-forward, so a
    # write of its own that finished the renames again would recurse.
    return GitJsonWorkflowWarehouse(root, partial(has_json_project, root), lambda project: None)


def build_intent_ref(old: str) -> str:
    return f"{_RENAMES_REF}{encode_project_segment(old)}"


def read_aliases(root: Path) -> list[ProjectAlias]:
    sha = _git.find_ref_sha(root, ALIASES_REF)
    if sha is None:
        return []
    try:
        return _ALIASES.validate_json(_git.read_blob(root, sha))
    except ValidationError as unreadable:
        raise CorruptRecordError(f"{root}@{ALIASES_REF}") from unreadable


def _read_intent(root: Path, sha: str) -> RenameIntent:
    try:
        return RenameIntent.model_validate_json(_git.read_blob(root, sha))
    except ValidationError as unreadable:
        raise CorruptRecordError(f"{root}@{sha}") from unreadable


def _find_intent(root: Path, old: str) -> tuple[RenameIntent, str] | None:
    sha = _git.find_ref_sha(root, build_intent_ref(old))
    return None if sha is None else (_read_intent(root, sha), sha)


def is_a_rename_pending_naming(root: Path, *names: str) -> bool:
    """Only an intent the finish can find, or a misfiled one would loop forever."""
    for _, sha in _git.list_refs(root, _RENAMES_REF):
        listed = _read_intent(root, sha)
        if listed.old not in names and listed.new not in names:
            continue
        if _find_intent(root, listed.old) is not None:
            return True
    return False


def finish_every_pending_rename(root: Path, *, index: CurrentNetworkIndex) -> None:
    """Run before any mirror scan. The network renames go first, so a project rename
    moves each network under the name it was renamed to. Building the mirror finishes
    every JSON intent first; the git intents follow."""
    _git_network_rename.rename_every_pending_network(root, index=index)
    mirror = ProjectMirror(root)
    finish_the_pending_renames_naming(root, mirror, index=index)
    _import_the_json_aliases(root)
    _git_network_rename.import_the_json_aliases(root)


def finish_the_pending_renames_naming(
    root: Path, mirror: ProjectMirror, *names: str, index: CurrentNetworkIndex
) -> None:
    """Only those naming one of ``names`` on either side, when given. Each is looked up
    again under its project locks, since another process may have finished it."""
    # Read before any lock: `record_lock` creates the directory this asks about.
    is_mirror_root_present = (root / PROJECTS_DIRECTORY).is_dir()
    for _, sha in _git.list_refs(root, _RENAMES_REF):
        listed = _read_intent(root, sha)
        if names and listed.old not in names and listed.new not in names:
            continue
        with _json_rename.hold_both_projects(root, listed.old, listed.new):
            found = _find_intent(root, listed.old)
            if found is None:
                continue
            _finish_or_discard(root, mirror, *found, is_mirror_root_present, index)
        logger.warning("finished the rename of project %r to %r", listed.old, listed.new)


def _finish_or_discard(
    root: Path,
    mirror: ProjectMirror,
    intent: RenameIntent,
    intent_sha: str,
    is_mirror_root_present: bool,
    index: CurrentNetworkIndex,
) -> None:
    """Call under ``hold_both_projects``."""
    if _is_the_restamp_pending(root, intent):
        with record_lock(build_project_aliases_path(root)):
            _finish_the_restamp(root, intent, intent_sha)
    elif _git.find_ref_sha(root, _build_current_ref(intent.old)) is None:
        _update_every_ref(root, [_build_intent_deletion(intent, intent_sha)])
        logger.warning("discarded the rename of absent project %r", intent.old)
    elif is_mirror_root_present and _was_the_mirror_changed_since(root, intent):
        _update_every_ref(root, [_build_intent_deletion(intent, intent_sha)])
        logger.warning(
            "discarded the rename of project %r, changed where NON_VERSIONED reads it",
            intent.old,
        )
    else:
        rename(root, mirror, intent, index=index, intent_sha=intent_sha)


def _was_the_mirror_changed_since(root: Path, intent: RenameIntent) -> bool:
    """Neither side's mirror record is there, but git published the old one, so
    NON_VERSIONED renamed or deleted it after the rename stopped. The scans that follow
    carry that newer edit into git. With no marker the old record was never mirrored,
    and the rename publishes it. A missing mirror root decides nothing, as in the reverse
    pass."""
    if any(build_project_record_path(root, name).exists() for name in (intent.old, intent.new)):
        return False
    marker_ref = _git.build_project_mirror_ref(encode_project_segment(intent.old))
    return _git.find_ref_sha(root, marker_ref) is not None


def _build_current_ref(project: str) -> str:
    return build_project_current_ref(encode_project_segment(project))


def build_network_moves(
    root: Path,
    old: str,
    new: str,
    refs: dict[tuple[str, str], _git.RecordRefs] | None = None,
    *,
    reads: _git.CachedReads,
) -> NetworkMoves:
    """No partition is extracted: each commit reuses its parent's tree but for the
    document, which is the one entry naming the project."""
    held = refs if refs is not None else _read_the_network_refs(root, old)
    return NetworkMoves(
        held,
        [
            _NetworkMove(name, each, _commit_the_network(reads, old, new, name, each.current))
            for (_, name), each in sorted(held.items())
            if each.current is not None
        ],
    )


def _read_the_network_refs(root: Path, project: str) -> dict[tuple[str, str], _git.RecordRefs]:
    return _git.read_network_refs(root, encode_project_segment(project))


def _describe(old: str, new: str) -> str:
    return f"from '{old}' to '{new}'"


def _commit_the_network(
    reads: _git.CachedReads, old: str, new: str, name_segment: str, tip: str
) -> str:
    root = reads.root
    document_name = f"{name_segment}.json"
    # The figures the filling job added live in a ref keyed by the old commit, and this
    # makes a new one, so they go into the document the rename writes.
    document = _git.read_document_with_added_figures(
        root, tip, json.loads(reads.read_blob_at_path(tip, document_name)), reader=reads.reader
    )
    document["project_name"] = new
    blob_sha = _git.write_object(root, (json.dumps(document, indent=2) + "\n").encode("utf-8"))
    tree_sha = _git.write_tree_from_entries(
        root,
        [
            each._replace(sha=blob_sha) if each.name == document_name else each
            for each in _git.list_tree_entries_with_run_values(root, tip)
        ],
    )
    parent = reads.read_commit_metadata(tip)
    return _git.commit_tree(
        root,
        tree_sha,
        tip,
        _TITLE,
        _describe(old, new),
        parent.version_number + 1,
        status=parent.status,
        identity=reads.read_commit_identity(),
    )


def rename(
    root: Path,
    mirror: ProjectMirror,
    intent: RenameIntent,
    moves: NetworkMoves | None = None,
    *,
    index: CurrentNetworkIndex,
    intent_sha: str | None = None,
) -> StoredProject:
    """Call under ``hold_both_projects``, with git holding ``intent.old``. ``intent_sha``
    is an intent ref already written, for a rename being finished; None starts one. Only a
    rename that starts here restamps: one being finished released its locks when it
    stopped, so NON_VERSIONED may have made a project under the old name since, and a
    stamp taken now would send that project's runs to the new name."""
    with _hold_every_network_and_the_aliases(root, intent.old):
        held = _read_the_network_refs(root, intent.old)
        if moves is None or moves.refs != held:
            moves = build_network_moves(root, intent.old, intent.new, held, reads=index.reads)
        project = _build_project_move(root, intent, index.reads)
        starting = intent_sha is None
        # Before the intent ref, as the network payloads are read before the JSON intent:
        # a workflow this move cannot read would otherwise leave a ref that every later
        # build of a warehouse on this root raises where it tries to finish it.
        workflow_records = build_git_workflows(root).read_every_record_to_move(intent.old)
        written = _write_the_intent_ref(root, intent) if intent_sha is None else intent_sha
        mtime_ns = _UNCHECKED_MTIME_NS
        if starting or not _has_the_mirror_moved(root, intent):
            mtime_ns = _move_the_mirror(root, mirror, intent, project, workflow_records)
        _rename_the_views(root, intent, held)
        _update_every_ref(
            root,
            [
                *_build_network_ref_updates(root, intent, moves, index.reads.reader),
                *_build_project_ref_updates(root, intent, project, mtime_ns),
                _build_alias_ref_update(root, intent),
                *([] if starting else [_build_intent_deletion(intent, written)]),
            ],
        )
        _write_the_moved_rows(index, intent, moves)
        if starting:
            _restamp_the_alias(root, *_record_the_restamp(root, intent, written))
        else:
            logger.warning("kept the first stamp of the rename of project %r", intent.old)
    return project.stored


def _rename_the_views(
    root: Path, intent: RenameIntent, held: dict[tuple[str, str], _git.RecordRefs]
) -> None:
    """Call under ``hold_every_network``, before the refs move: once they have, no
    intent is left to find these by. The JSON steps move the views of a network
    whose mirror record they find, and git holds networks whose record is missing."""
    new_segment = encode_project_segment(intent.new)
    for old_segment, name in held:
        old_record = build_network_record_path_from_segments(root, old_segment, name)
        # A record here was made under the old name since the mirror moved, as
        # NON_VERSIONED can while a rename is stopped, and the views are its own.
        if not old_record.exists():
            rename_views_if_present(
                old_record, build_network_record_path_from_segments(root, new_segment, name)
            )


def _write_the_moved_rows(
    index: CurrentNetworkIndex, intent: RenameIntent, moves: NetworkMoves
) -> None:
    """Each moved network has a new commit, so it moves to the top of newest-first."""
    old_segment = encode_project_segment(intent.old)
    new_segment = encode_project_segment(intent.new)
    for move in moves.networks:
        index.delete_network(NetworkSegments(old_segment, move.name_segment))
        index.save_network_from_git(
            NetworkSegments(new_segment, move.name_segment), move.commit_sha
        )


def _finish_the_restamp(root: Path, intent: RenameIntent, intent_sha: str) -> None:
    """A stop before the restamp was recorded keeps the first stamp: a time taken now
    would follow any project NON_VERSIONED made under the old name since, which is
    worse than missing a run that read the old name during the rename."""
    if intent.restamped_at is None:
        _update_every_ref(root, [_build_intent_deletion(intent, intent_sha)])
        logger.warning("kept the first stamp of the rename of project %r", intent.old)
        return
    _restamp_the_alias(root, intent, intent_sha)


def _restamp_the_alias(root: Path, intent: RenameIntent, intent_sha: str) -> None:
    """Call holding the alias lock. A git read takes no lock, so a run can read the old
    name until the ref transaction commits; restamping after it, still under the locks,
    puts every such run before ``renamed_at``. The intent ref goes in the same transaction
    as git's restamp, so a stop before it leaves the roll-forward to restamp. The mirror's
    copy goes first, so a stop between the two leaves it for the next construction to
    import. ``intent`` carries the recorded ``restamped_at``, so a roll-forward writes
    the stamp this rename chose rather than the time it reopened."""
    written = intent.build_alias()
    restamped = intent.build_restamped_alias()
    _json_rename.replace_alias(root, written, restamped)
    held = read_aliases(root)
    _update_every_ref(
        root,
        [
            _build_aliases_update(root, [restamped if each == written else each for each in held]),
            _build_intent_deletion(intent, intent_sha),
        ],
    )


def _record_the_restamp(
    root: Path, intent: RenameIntent, intent_sha: str
) -> tuple[RenameIntent, str]:
    stamped = intent.model_copy(update={"restamped_at": datetime.now(UTC)})
    sha = _git.write_object(root, (stamped.model_dump_json(indent=2) + "\n").encode("utf-8"))
    _git.update_refs(root, [_git.RefUpdate(build_intent_ref(intent.old), sha, intent_sha)])
    return stamped, sha


def _is_the_restamp_pending(root: Path, intent: RenameIntent) -> bool:
    """Only the ref transaction moves both current refs and writes the unrestamped alias
    to git, and only the restamp takes that alias away."""
    return (
        _git.find_ref_sha(root, _build_current_ref(intent.old)) is None
        and _git.find_ref_sha(root, _build_current_ref(intent.new)) is not None
        and intent.build_alias() in read_aliases(root)
    )


def _build_intent_deletion(intent: RenameIntent, intent_sha: str) -> _git.RefUpdate:
    return _git.RefUpdate(build_intent_ref(intent.old), _git.UNBORN, intent_sha)


@contextmanager
def _hold_every_network_and_the_aliases(root: Path, old: str) -> Iterator[None]:
    """Call under ``hold_both_projects``."""
    with hold_every_network(root, old), record_lock(build_project_aliases_path(root)):
        yield


@contextmanager
def hold_every_network(root: Path, project: str) -> Iterator[list[Path]]:
    """The record path of every network of ``project`` that git or the mirror holds,
    sorted, with each one's lock held. Call under the project lock, so no network of
    ``project`` arrives after the listing."""
    segment = encode_project_segment(project)
    paths = {
        build_network_record_path_from_segments(root, segment, name)
        for _, name in _git.read_network_refs(root, segment)
    }
    paths.update(list_network_record_paths(root, project))
    with ExitStack() as held:
        for path in sorted(paths):
            held.enter_context(record_lock(path))
        yield sorted(paths)


def _build_project_move(root: Path, intent: RenameIntent, reads: _git.CachedReads) -> _ProjectMove:
    old_segment = encode_project_segment(intent.old)
    tip = _git.find_ref_sha(root, build_project_current_ref(old_segment), reader=reads.reader)
    if tip is None:
        raise_logged(logger, ProjectNotFoundError(intent.old))
    old_stored = _git.read_stored_project(reads, old_segment, tip)
    kept = old_stored.project.description
    project = ProjectModel(
        name=intent.new, description=kept if intent.description is None else intent.description
    )
    new_segment = encode_project_segment(intent.new)
    blob_sha = _git.write_object(root, (project.model_dump_json(indent=2) + "\n").encode("utf-8"))
    commit_sha = _git.commit_tree(
        root,
        _git.write_tree(root, {f"{new_segment}.json": blob_sha}),
        tip,
        _TITLE,
        _describe(intent.old, intent.new),
        reads.read_commit_metadata(tip).version_number + 1,
        identity=reads.read_commit_identity(),
    )
    return _ProjectMove(
        tip,
        _git.find_ref_sha(root, _git.build_project_mirror_ref(old_segment), reader=reads.reader),
        commit_sha,
        _git.read_stored_project(reads, new_segment, commit_sha),
        old_stored,
    )


def _write_the_intent_ref(root: Path, intent: RenameIntent) -> str:
    sha = _git.write_object(root, (intent.model_dump_json(indent=2) + "\n").encode("utf-8"))
    _git.update_refs(root, [_git.RefUpdate(build_intent_ref(intent.old), sha, _git.UNBORN)])
    return sha


def _has_the_mirror_moved(root: Path, intent: RenameIntent) -> bool:
    """The alias present and the JSON intent gone mean the JSON steps finished. Rerunning
    them could sweep in a project NON_VERSIONED made under the old name since."""
    return (
        intent.build_alias() in _json_rename.read_aliases(root)
        and _json_rename.find_intent(root, intent.old) is None
    )


def _move_the_mirror(
    root: Path,
    mirror: ProjectMirror,
    intent: RenameIntent,
    project: _ProjectMove,
    records: Sequence[WorkflowRecord],
) -> int:
    """Writes git's own project record, so both backends read the same stamps, and
    answers its mtime for the publish marker. Publishes the old record first when the
    mirror lacks both, so the JSON adapter alone can finish the JSON intent.

    ``records`` are the workflows the caller read before it wrote either intent.
    """
    old_path = build_project_record_path(root, intent.old)
    if not old_path.exists() and not build_project_record_path(root, intent.new).exists():
        mirror.save_project(project.old_stored)
    with _json_rename.hold_every_network_and_the_aliases(root, intent.old) as paths:
        payloads = _json_rename.read_network_payloads(paths)
        _json_rename.write_intent(root, intent)
        for path, payload in zip(paths, payloads, strict=True):
            _json_rename.move_network(root, path, payload, intent.new)
        # Inside the intent, so a stop here is rolled forward with the networks.
        workflows = build_git_workflows(root)
        for record in records:
            workflows.update_project(record.key, intent.new)
        mtime_ns = mirror.save_project(project.stored)
        old_path.unlink(missing_ok=True)
        _json_rename.add_alias(root, intent)
        _json_rename.clear_intent(root, intent)
    return mtime_ns


def _update_every_ref(root: Path, updates: list[_git.RefUpdate]) -> None:
    _git.update_refs(root, updates)


def _build_network_ref_updates(
    root: Path, intent: RenameIntent, moves: NetworkMoves, reader: GitReader | None
) -> list[_git.RefUpdate]:
    old_segment = encode_project_segment(intent.old)
    new_segment = encode_project_segment(intent.new)
    markers = _git.read_published_mirror_markers(
        root,
        [((old_segment, move.name_segment), move.refs) for move in moves.networks],
        reader=reader,
    )
    updates: list[_git.RefUpdate] = []
    for move in moves.networks:
        old = f"{_git.REF_ROOT}/networks/{old_segment}/{move.name_segment}"
        new = f"{_git.REF_ROOT}/networks/{new_segment}/{move.name_segment}"
        versions = [sha for _, sha in move.refs.versions]
        updates += [
            _git.RefUpdate(f"{new}/current", move.commit_sha, _git.UNBORN),
            *(
                _git.RefUpdate(f"{new}/versions/{sha}", sha, _git.UNBORN)
                for sha in [*versions, move.commit_sha]
            ),
            _git.RefUpdate(f"{old}/current", _git.UNBORN, str(move.refs.current)),
            *(_git.RefUpdate(ref, _git.UNBORN, sha) for ref, sha in move.refs.versions),
        ]
        if move.refs.mirror is not None:
            updates.append(_git.RefUpdate(f"{old}/mirror", _git.UNBORN, move.refs.mirror))
            marker = markers.get((old_segment, move.name_segment))
            moved = build_network_record_path_from_segments(root, new_segment, move.name_segment)
            if marker is not None and not holds_views_alone(moved):
                updates.append(
                    _git.RefUpdate(
                        f"{new}/mirror", _carry_the_marker(root, marker, move), _git.UNBORN
                    )
                )
    return updates


def _carry_the_marker(root: Path, marker: _git.MirrorPublish, move: _NetworkMove) -> str:
    """The mirror file keeps its mtime through the move, so the marker does too: a record
    in step with its tip stays in step with the rename commit, and a stale one stays
    stale for the scans to settle."""
    in_step = marker.commit_sha == move.refs.current
    return _git.write_mirror_publish(
        root, marker.mtime_ns, move.commit_sha if in_step else marker.commit_sha
    )


def _build_project_ref_updates(
    root: Path, intent: RenameIntent, project: _ProjectMove, mtime_ns: int
) -> list[_git.RefUpdate]:
    old_segment = encode_project_segment(intent.old)
    new_segment = encode_project_segment(intent.new)
    updates = [
        _git.RefUpdate(build_project_current_ref(new_segment), project.commit_sha, _git.UNBORN),
        _git.RefUpdate(
            _git.build_project_mirror_ref(new_segment),
            _git.write_mirror_publish(root, mtime_ns, project.commit_sha),
            _git.UNBORN,
        ),
        _git.RefUpdate(build_project_current_ref(old_segment), _git.UNBORN, project.tip),
    ]
    if project.mirror is not None:
        updates.append(
            _git.RefUpdate(_git.build_project_mirror_ref(old_segment), _git.UNBORN, project.mirror)
        )
    return updates


def _build_alias_ref_update(root: Path, intent: RenameIntent) -> _git.RefUpdate:
    alias = intent.build_alias()
    held = read_aliases(root)
    return _build_aliases_update(root, held if alias in held else [*held, alias])


def _build_aliases_update(root: Path, aliases: list[ProjectAlias]) -> _git.RefUpdate:
    """Guarded on the sha read here, so call it under the alias lock."""
    expected = _git.find_ref_sha(root, ALIASES_REF) or _git.UNBORN
    blob_sha = _git.write_object(root, _ALIASES.dump_json(aliases, indent=2) + b"\n")
    return _git.RefUpdate(ALIASES_REF, blob_sha, expected)


def _import_the_json_aliases(root: Path) -> None:
    """A root renamed under NON_VERSIONED holds its aliases in the mirror alone. Looked up
    with no lock first, because taking one creates the mirror root."""
    if not _json_rename.read_aliases(root):
        return
    with record_lock(build_project_aliases_path(root)):
        held = read_aliases(root)
        missing = [each for each in _json_rename.read_aliases(root) if each not in held]
        if not missing:
            return
        _git.update_refs(root, [_build_aliases_update(root, [*held, *missing])])
    logger.info("imported %d project alias(es) written outside git", len(missing))
