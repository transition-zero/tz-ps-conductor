"""A git project rename, in a module that imports neither git adapter, because the
network adapter's construction has to finish a pending one before its mirror scan.

The rename writes an intent ref first, moves the mirror records with the JSON rename's
own steps, and then moves every ref in one ``update-ref --stdin`` transaction that also
rewrites the alias ref and deletes the intent. Every step before that transaction is
safe to repeat, so the next construction, or the next write naming either project,
finishes whatever a stopped process left.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import NamedTuple

from pydantic import TypeAdapter, ValidationError
from tz_ps_models import ProjectAlias, ProjectModel, ProjectRecord

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound import _git, _json_rename
from tz_ps_datawarehouse.adapters.outbound._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound._json_rename import RenameIntent
from tz_ps_datawarehouse.adapters.outbound._paths import (
    build_network_record_path_from_segments,
    build_project_aliases_path,
    build_project_record_path,
    encode_project_segment,
    list_network_record_paths,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound._project_gate import build_project_current_ref
from tz_ps_datawarehouse.errors import CorruptRecordError, ProjectNotFoundError

logger = logging.getLogger(__name__)

ALIASES_REF = f"{_git.REF_ROOT}/project-aliases"
_RENAMES_REF = f"{_git.REF_ROOT}/renames/"
_TITLE = "Rename project"
_ALIASES = TypeAdapter(list[ProjectAlias])

_UNCHECKED_MTIME_NS = 0
"""A marker mtime no mirror file holds, so the forward scan compares the file with the
tip instead of trusting it. Used when this rename did not write the file itself."""


class _NetworkMove(NamedTuple):
    name_segment: str
    refs: _git.RecordRefs
    commit_sha: str


class NetworkMoves(NamedTuple):
    """The rename commits for every network of the old project, and the refs they were
    built from, so a caller holding the locks can tell whether they still apply."""

    refs: dict[tuple[str, str], _git.RecordRefs]
    networks: list[_NetworkMove]


class _ProjectMove(NamedTuple):
    tip: str
    mirror: str | None
    commit_sha: str
    record: ProjectRecord
    old_record: ProjectRecord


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


def finish_every_pending_rename(root: Path) -> None:
    """Run before any mirror scan. Building the mirror finishes every JSON intent first,
    whether a NON_VERSIONED rename or the mirror step of a git one left it; the git
    intents follow, and then any alias only the JSON side holds is imported."""
    mirror = ProjectMirror(root)
    finish_the_pending_renames_naming(root, mirror)
    _import_the_json_aliases(root)


def finish_the_pending_renames_naming(root: Path, mirror: ProjectMirror, *names: str) -> None:
    """Every pending git rename, or only those naming one of ``names`` on either side.

    Listed with no lock held, so each is looked up again under its project locks:
    another process may have finished it in between.
    """
    for _, sha in _git.list_refs(root, _RENAMES_REF):
        listed = _read_intent(root, sha)
        if names and listed.old not in names and listed.new not in names:
            continue
        with _json_rename.hold_both_projects(root, listed.old, listed.new):
            found = _find_intent(root, listed.old)
            if found is None:
                continue
            intent, intent_sha = found
            if _git.find_ref_sha(root, _build_current_ref(intent.old)) is None:
                _update_every_ref(root, [_build_intent_deletion(intent, intent_sha)])
                logger.warning("discarded the rename of absent project %r", intent.old)
                continue
            rename(root, mirror, intent, intent_sha=intent_sha)
        logger.warning("finished the rename of project %r to %r", listed.old, listed.new)


def _build_current_ref(project: str) -> str:
    return build_project_current_ref(encode_project_segment(project))


def build_network_moves(
    root: Path, old: str, new: str, refs: dict[tuple[str, str], _git.RecordRefs] | None = None
) -> NetworkMoves:
    """No partition is extracted: each commit reuses its parent's tree but for the
    document, which is the one entry naming the project."""
    held = refs if refs is not None else _read_the_network_refs(root, old)
    return NetworkMoves(
        held,
        [
            _NetworkMove(name, each, _commit_the_network(root, old, new, name, each.current))
            for (_, name), each in sorted(held.items())
            if each.current is not None
        ],
    )


def _read_the_network_refs(root: Path, project: str) -> dict[tuple[str, str], _git.RecordRefs]:
    return _git.read_network_refs(root, encode_project_segment(project))


def _describe(old: str, new: str) -> str:
    return f"from '{old}' to '{new}'"


def _commit_the_network(root: Path, old: str, new: str, name_segment: str, tip: str) -> str:
    document_name = f"{name_segment}.json"
    document = json.loads(_git.read_blob_at_path(root, tip, document_name))
    document["project_name"] = new
    blob_sha = _git.write_object(root, (json.dumps(document, indent=2) + "\n").encode("utf-8"))
    tree_sha = _git.write_tree_from_entries(
        root,
        [
            each._replace(sha=blob_sha) if each.name == document_name else each
            for each in _git.list_tree_entries(root, tip)
        ],
    )
    parent = _git.read_commit_metadata(root, tip)
    return _git.commit_tree(
        root,
        tree_sha,
        tip,
        _TITLE,
        _describe(old, new),
        parent.version_number + 1,
        status=parent.status,
    )


def rename(
    root: Path,
    mirror: ProjectMirror,
    intent: RenameIntent,
    moves: NetworkMoves | None = None,
    *,
    intent_sha: str | None = None,
) -> ProjectRecord:
    """Call under ``hold_both_projects``, with git holding ``intent.old``.
    ``intent_sha`` names an intent ref already written, which is a rename being
    finished; None writes it, which is a rename starting."""
    with _hold_every_network_and_the_aliases(root, intent.old):
        held = _read_the_network_refs(root, intent.old)
        if moves is None or moves.refs != held:
            moves = build_network_moves(root, intent.old, intent.new, held)
        project = _build_project_move(root, intent)
        starting = intent_sha is None
        written = _write_the_intent_ref(root, intent) if intent_sha is None else intent_sha
        mtime_ns = _UNCHECKED_MTIME_NS
        if starting or not _has_the_mirror_moved(root, intent):
            mtime_ns = _move_the_mirror(root, mirror, intent, project)
        _update_every_ref(
            root,
            [
                *_build_network_ref_updates(root, intent, moves),
                *_build_project_ref_updates(root, intent, project, mtime_ns),
                _build_alias_ref_update(root, intent),
                _build_intent_deletion(intent, written),
            ],
        )
    return project.record


def _build_intent_deletion(intent: RenameIntent, intent_sha: str) -> _git.RefUpdate:
    return _git.RefUpdate(build_intent_ref(intent.old), _git.UNBORN, intent_sha)


@contextmanager
def _hold_every_network_and_the_aliases(root: Path, old: str) -> Iterator[None]:
    """Every network lock of ``old`` git or the mirror holds, sorted by path, then the
    alias lock. Call under ``hold_both_projects``, so no network can be added to ``old``
    once it is listed here."""
    segment = encode_project_segment(old)
    paths = {
        build_network_record_path_from_segments(root, segment, name)
        for _, name in _git.read_network_refs(root, segment)
    }
    paths.update(list_network_record_paths(root, old))
    with ExitStack() as held:
        for path in sorted(paths):
            held.enter_context(record_lock(path))
        held.enter_context(record_lock(build_project_aliases_path(root)))
        yield


def _build_project_move(root: Path, intent: RenameIntent) -> _ProjectMove:
    old_segment = encode_project_segment(intent.old)
    tip = _git.find_ref_sha(root, build_project_current_ref(old_segment))
    if tip is None:
        raise_logged(logger, ProjectNotFoundError(intent.old))
    old_record = _git.read_project_record(root, old_segment, tip)
    kept = old_record.project.description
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
        _git.read_commit_metadata(root, tip).version_number + 1,
    )
    return _ProjectMove(
        tip,
        _git.find_ref_sha(root, _git.build_project_mirror_ref(old_segment)),
        commit_sha,
        _git.read_project_record(root, new_segment, commit_sha),
        old_record,
    )


def _write_the_intent_ref(root: Path, intent: RenameIntent) -> str:
    sha = _git.write_object(root, (intent.model_dump_json(indent=2) + "\n").encode("utf-8"))
    _git.update_refs(root, [_git.RefUpdate(build_intent_ref(intent.old), sha, _git.UNBORN)])
    return sha


def _has_the_mirror_moved(root: Path, intent: RenameIntent) -> bool:
    """The JSON steps add the alias and then clear their intent, so both mean they ran to
    the end. Rerunning them after that could move a project made under the old name
    since, by NON_VERSIONED, into this one."""
    alias = ProjectAlias(old_name=intent.old, new_name=intent.new, renamed_at=intent.renamed_at)
    return (
        alias in _json_rename.read_aliases(root)
        and _json_rename.find_intent(root, intent.old) is None
    )


def _move_the_mirror(
    root: Path, mirror: ProjectMirror, intent: RenameIntent, project: _ProjectMove
) -> int:
    """The JSON rename's steps, writing git's own project record so both backends read
    the same stamps. Answers that record's mtime, for its publish marker.

    The old record is published first when the mirror lacks both, so the JSON intent
    written here can always be finished by the JSON adapter alone.
    """
    old_path = build_project_record_path(root, intent.old)
    if not old_path.exists() and not build_project_record_path(root, intent.new).exists():
        mirror.save_project(project.old_record)
    with _json_rename.hold_every_network_and_the_aliases(root, intent.old) as paths:
        payloads = _json_rename.read_network_payloads(paths)
        _json_rename.write_intent(root, intent)
        for path, payload in zip(paths, payloads, strict=True):
            _json_rename.move_network(root, path, payload, intent.new)
        mtime_ns = mirror.save_project(project.record)
        old_path.unlink(missing_ok=True)
        _json_rename.add_alias(root, intent)
        _json_rename.clear_intent(root, intent)
    return mtime_ns


def _update_every_ref(root: Path, updates: list[_git.RefUpdate]) -> None:
    _git.update_refs(root, updates)


def _build_network_ref_updates(
    root: Path, intent: RenameIntent, moves: NetworkMoves
) -> list[_git.RefUpdate]:
    old_segment = encode_project_segment(intent.old)
    new_segment = encode_project_segment(intent.new)
    markers = _git.read_published_mirror_markers(
        root, [((old_segment, move.name_segment), move.refs) for move in moves.networks]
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
            if marker is not None:
                updates.append(
                    _git.RefUpdate(
                        f"{new}/mirror", _carry_the_marker(root, marker, move), _git.UNBORN
                    )
                )
    return updates


def _carry_the_marker(root: Path, marker: _git.MirrorPublish, move: _NetworkMove) -> str:
    """The mirror file keeps its mtime through the move, so the marker keeps its mtime
    too: a record in step with its tip stays in step with the rename commit, and a stale
    or edited one stays stale or edited for the construction scans to settle."""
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
    alias = ProjectAlias(old_name=intent.old, new_name=intent.new, renamed_at=intent.renamed_at)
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
