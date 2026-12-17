"""Low-level git plumbing shared by the git-backed warehouse adapters.

Uses git plumbing commands (hash-object, mktree, commit-tree, update-ref,
for-each-ref, rev-parse, cat-file) against the object store and refs
directly - never a working tree or content-mutating porcelain commands
like `git commit`/`git checkout`.

Two narrow exceptions read/write repository setup rather than content:
 -`git init` (create_repository_if_absent, to create the repository)
 - `git config` (to read the committer identity, and to write `_REPOSITORY_SETTINGS`).

One deletes content: `git gc` (run_garbage_collection_when_due), which prunes only
objects older than `GARBAGE_COLLECTION_PRUNE_WINDOW`, so a save still writing keeps its
objects though no ref names them yet.

Every function takes the warehouse root as `root`/`cwd`, or a `CachedReads` holding it;
Every git invocation here is scoped to that repository.

Git is the sole source of truth for content: callers never read a file
off disk for anything a Protocol method returns. Each version's commit
tree is a single-entry tree (just that network's own blob) rather than a
copy of the parent's whole tree - nothing ever reads one network's data
through another network's tree, so there is no need to reconstruct a
shared, repo-wide snapshot on every write.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache, partial
from pathlib import Path
from tempfile import TemporaryFile
from typing import IO, Any, NamedTuple, NoReturn

from pydantic import ValidationError
from tz_ps_models import (
    AuthoringStep,
    CopiedFrom,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    SeriesIdentity,
    VersionId,
)

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._run_values import RUN_VALUES_FILE
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    SeriesToCopy,
    StoredSeries,
    VersionToWrite,
    build_partition_files,
    build_partition_pair,
    build_version_to_write,
    holds_a_partition,
    list_files_to_read,
    parse_partition_pair,
    parse_partition_pairs,
    parse_stored_network,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import build_document_group_plan
from tz_ps_datawarehouse.adapters.outbound._stored_project import StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_objects import (
    build_commit_content,
    is_writable_identity,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import GitReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import (
    PACKED_REFS_TIMEOUT_SECONDS,
    GitWriter,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_run_values_path,
    encode_project_segment,
    encode_segment,
    list_network_record_paths,
    list_project_record_paths,
    parse_network_segments,
    parse_project_segment,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._process_starter import (
    start_the_process_starter,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_aggregates import (
    write_stored_aggregates,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    PARSED_DOCUMENT_CACHE_BYTES,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    AUTHORING_IMPORT_KEY,
    StoredNetwork,
    find_run_values_name,
    holds_a_dimension,
    parse_authoring_step,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import CorruptRecordError, GitCommandError, GitNotInstalledError
from tz_ps_datawarehouse.git_installed import is_git_installed

logger = logging.getLogger(__name__)

REF_ROOT = "refs/tz-ps-warehouse"
ATTEMPT_REFS_PREFIX = f"{REF_ROOT}/attempts/"
RUN_VALUES_REFS_PREFIX = f"{REF_ROOT}/run-values/"
"""Where a version's run values live once added after its commit, keyed by the commit, so
the version keeps its id. A ref there wins over the commit's own run values file."""

RUN_VALUES_BY_LABEL_FILE = "run_values_by_label.parquet"
RUN_VALUES_BY_LABEL_REFS_PREFIX = f"{REF_ROOT}/run-values-by-label/"
"""Where a network that holds a dimension keeps its run values, in place of
``RUN_VALUES_FILE`` and ``RUN_VALUES_REFS_PREFIX``. Its file holds a set of rows for each
label, and an app released before the ``coordinates`` column would add the sets together,
so that app must find no file under the names it knows."""

_RUN_VALUES_FILES = (RUN_VALUES_BY_LABEL_FILE, RUN_VALUES_FILE)
FIGURES_REFS_PREFIX = f"{REF_ROOT}/figures/"
"""A version's figures added after its commit (#2801): a blob of the JSON object whose
keys are metadata keys. A commit is written once, so a figure the write could not work
out arrives here."""
AGGREGATES_REFS_PREFIX = f"{REF_ROOT}/aggregates/"
"""A version's series aggregates worked out after its commit: the blob of the parquet file
a commit written by a later release holds as ``AGGREGATES_FILE``. A commit is written once,
so a version an earlier release wrote gains its aggregates here."""
QUERY_ANSWERS_REFS_PREFIX = f"{REF_ROOT}/query-answers/"
"""A version's query answers: a blob of the JSON object whose keys are request digests. It is
read on demand and never merged into a version's document, unlike the figures ref beside it,
which every read of the version merges."""


_VERSION_NUMBER_TRAILER = "Version-Number"
_AUTHORING_RUN_TRAILER = "Authoring-Run"
"""Absent on a version a person saved, which is what None means."""

_AUTHORING_ATTEMPT_TRAILER = "Authoring-Attempt"
"""Which attempt at that run wrote it. Part of the commit's identity, so two attempts
that fail the same way in the same second are still two versions rather than one sha."""

_RESTORED_FROM_TRAILER = "Restored-From"
"""Absent on a version no restore wrote."""

_AUTHORING_IMPORT_TRAILER = "Authoring-Import"
"""On the first commit of a network a file import created, and absent on every other."""

_AUTHORING_WORKFLOW_RUN_TRAILER = "Authoring-Workflow-Run"
"""Written with the one below, on a version a workflow step saved, and absent on every
other."""

_AUTHORING_STEP_TRAILER = "Authoring-Step"

_STATUS_TRAILER = "Status"

_COPIED_FROM_PROJECT_TRAILER = "Copied-From-Project"
"""Empty for the unassigned project. Written with the two below, on a copy's
first commit alone."""

_COPIED_FROM_NETWORK_TRAILER = "Copied-From-Network"
_COPIED_FROM_VERSION_TRAILER = "Copied-From-Version"

_WRITTEN_AT_TRAILER = "Written-At"

_DEFAULT_STATUS = "not_run"
"""What a commit written before the status trailer existed reports."""

_DATE_VARIABLES = ("GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE")

_MIGRATED_VERSION_NUMBER = 1
_GENERIC_PROJECT_TITLE = "Imported from existing warehouse"
_RECONCILED_TITLE = "Imported an update made outside git"
"""A record git already held, found to have moved under NON_VERSIONED since - the
newest edit wins, committed as a new version rather than left stale or discarded."""


_PATH_GIT = "git"
_git_launcher = _PATH_GIT


def configure_git(git_path: str | None) -> None:
    """Process-wide, as the binary the exec path names is: the last GIT warehouse built
    decides which git every adapter in the process runs."""
    global _git_launcher
    launcher = os.path.expanduser(git_path) if git_path else _PATH_GIT
    if os.path.dirname(launcher):
        # Git runs with the repository as its working directory, so a relative path is
        # pinned to the process's here.
        launcher = os.path.abspath(launcher)
    _git_launcher = launcher
    _find_exec_path_git.cache_clear()
    can_run_git_reader.cache_clear()


def validate_git_installed() -> None:
    if not is_git_installed(_git_launcher):
        configured = None if _git_launcher == _PATH_GIT else _git_launcher
        raise_logged(logger, GitNotInstalledError(configured))
    logger.debug("git binary found")


_GIT_READER_VERSION = (2, 36)
"""The first git whose ``cat-file`` takes ``--batch-command``, which the reader runs."""

_GIT_VERSION = re.compile(r"git version (\d+)\.(\d+)")


@lru_cache(maxsize=1)
def can_run_git_reader() -> bool:
    """False, with a warning, on a git too old for the reader or whose version cannot be
    read, so the warehouse starts a process for each read rather than failing every one."""
    output = _read_git_version()
    found = _GIT_VERSION.match(output)
    if found is not None and (int(found[1]), int(found[2])) >= _GIT_READER_VERSION:
        return True
    logger.warning(
        "%s is older than git 2.36, so every warehouse read starts a git process; "
        "a newer git reads faster",
        output or "this git",
    )
    return False


def _read_git_version() -> str:
    try:
        result = subprocess.run(_build_git_command(["version"]), capture_output=True)
    except OSError:
        return ""
    return result.stdout.decode("utf-8", errors="replace").strip()


def build_git_reader(root: Path) -> GitReader:
    """It starts its process on the first read, so build it before ``root`` holds a
    repository if need be. Build it from a thread at the priority the server serves requests
    at, which ``start_the_process_starter`` says why."""
    start_the_process_starter()
    return GitReader(root, _build_git_command, _REPOSITORY_SELECTION_VARIABLES)


def build_git_writer(root: Path) -> GitWriter:
    """Build it as ``build_git_reader`` is built, and for the same reason."""
    start_the_process_starter()
    return GitWriter(root, _build_git_command, _REPOSITORY_SELECTION_VARIABLES)


def can_write_in_process(root: Path) -> bool:
    """Call once ``root`` holds a repository. The writer names objects by SHA-1, which a
    repository of another object format does not read, and writes under ``.git``, which
    a linked worktree or a separate git directory holds as a file. It writes a commit with
    no ``encoding`` header, which ``commit-tree`` adds under any ``i18n.commitEncoding`` but
    UTF-8, and maps no object to a second hash, which ``extensions.compatObjectFormat``
    keeps. It syncs and shares objects as git does by default, so any ``core.fsync``,
    ``core.fsyncObjectFiles`` or ``core.sharedRepository`` leaves the writes to git. Its
    ``update-ref`` runs outside the repository, where a relative ``core.hooksPath`` would
    name no hook. The object format is asked of the repository, because a config read
    answers a value the environment sets over the repository's own, and the config is read
    without ``GIT_CONFIG``, which ``commit-tree`` ignores."""
    if not (root / ".git").is_dir() or not can_run_git_reader():
        return False
    object_format = _run_git(
        ["rev-parse", "--show-object-format"], cwd=root, on_error_raise=False
    ).decode("utf-8")
    found = _read_config_values(
        root,
        r"^(extensions\.compatobjectformat|i18n\.commitencoding"
        r"|core\.(fsync|fsyncobjectfiles|sharedrepository|hookspath))$",
        unset=("GIT_CONFIG",),
    )
    return (
        object_format.strip() == "sha1"
        and not found.keys() - {"i18n.commitencoding", "core.hookspath"}
        and found.get("i18n.commitencoding", "utf-8").lower() in ("utf-8", "utf8")
        and Path(found.get("core.hookspath", root)).expanduser().is_absolute()
    )


def create_repository_if_absent(
    root: Path,
    *,
    before_the_scan: Callable[[Path], None] | None = None,
    reads: CachedReads | None = None,
) -> bool:
    """Make `root` a git repository when it is not one already.

    Returns True if `root` was newly initialized (no prior `.git`), False
    if it was already a git repository. Checked directly via `.git`
    rather than `git rev-parse --git-dir`, which would otherwise walk up
    to an ancestor repository if `root` happens to be nested inside one.

    Also imports any JSON warehouse record git does not hold a ref for yet - checked
    on every call, not just when the repository is first created, since a root can
    move back to NON_VERSIONED and gain new records between one construction and the
    next. Cheap to repeat: a record git already holds costs one ref read, not the
    full document load a genuine import needs, so this warehouse's own mirror files
    add no real cost to a later construction.

    ``before_the_scan`` runs before that import, which would read a rename's half-moved
    mirror as new records.
    """
    root.mkdir(parents=True, exist_ok=True)

    git_existed = (root / ".git").exists()
    if git_existed:
        logger.debug("%s is already a git repository", root)
    else:
        logger.info("initializing git repository at %s", root)
        _run_git(["init", "--quiet"], cwd=root)

    _write_repository_settings(root)

    if before_the_scan is not None:
        before_the_scan(root)
    _migrate_if_needed(root, reads or CachedReads(root))

    return not git_existed


_REPOSITORY_SETTINGS = {
    "core.longpaths": "true",
    "core.packedrefstimeout": str(PACKED_REFS_TIMEOUT_SECONDS * 1000),
}
"""``core.longpaths``: a ref nests two encoded segments and a 40-character commit id,
which passes Windows' 260-character limit on names well short of the length the models
allow; git enforces that limit itself unless told not to.

``core.packedrefstimeout``: a ref delete and the scheduled ``pack-refs`` both take
``packed-refs.lock``, and git gives up on it after 1 s by default.

Each key is in lower case, as git answers it, or it is written again on every start."""


def _write_repository_settings(root: Path) -> None:
    pattern = "^(" + "|".join(re.escape(key) for key in _REPOSITORY_SETTINGS) + ")$"
    output = _run_git(
        ["config", "--local", "-z", "--get-regexp", pattern], cwd=root, on_error_raise=False
    ).decode("utf-8")
    held: dict[str, str] = {}
    for entry in output.split("\0"):
        key, _, value = entry.partition("\n")
        held[key] = value
    for key, value in _REPOSITORY_SETTINGS.items():
        if held.get(key, "").strip() != value:
            _run_git(["config", "--local", key, value], cwd=root)


def commit_tree(
    root: Path,
    tree_sha: str,
    parent_sha: str | None,
    title: str,
    description: str,
    version_number: int,
    authoring_run_id: str | None = None,
    status: str = _DEFAULT_STATUS,
    authoring_attempt_id: str | None = None,
    copied_from: CopiedFrom | None = None,
    restored_from: str | None = None,
    identity: CommitIdentity | None = None,
    authoring_import_id: str | None = None,
    authoring_step: AuthoringStep | None = None,
    writer: GitWriter | None = None,
) -> str:
    return _commit_tree(
        root,
        tree_sha,
        parent_sha,
        title,
        description,
        version_number,
        authoring_run_id=authoring_run_id,
        status=status,
        authoring_attempt_id=authoring_attempt_id,
        copied_from=copied_from,
        restored_from=restored_from,
        identity=identity,
        authoring_import_id=authoring_import_id,
        authoring_step=authoring_step,
        writer=writer,
    )


def list_refs(root: Path, *patterns: str) -> list[tuple[str, str]]:
    """(ref, sha) pairs for every ref a pattern names, in one ``for-each-ref``. A pattern
    is a whole ref name or a prefix ending in ``/``; git reads one holding ``*``, ``?``
    or ``[`` as a glob."""
    output = _run_git(
        ["for-each-ref", "--format=%(refname) %(objectname)", *patterns], cwd=root
    ).decode("utf-8")

    return [_parse_ref_sha(line) for line in output.splitlines() if line]


class RefSnapshot:
    """The refs one operation read together. Never keep one past that operation: another
    process may move any of them the moment after the read."""

    def __init__(self, held: list[tuple[str, str]]) -> None:
        self._held = dict(held)

    def find(self, ref: str) -> str | None:
        return self._held.get(ref)

    def list_under(self, prefix: str) -> list[tuple[str, str]]:
        return [(ref, sha) for ref, sha in self._held.items() if ref.startswith(prefix)]


def read_refs(root: Path, *patterns: str, reader: GitReader | None = None) -> RefSnapshot:
    """See ``list_refs`` for what a pattern may be. With ``reader``, a whole ref name is
    read through it, and it matches that ref alone."""
    if reader is None:
        return RefSnapshot(list_refs(root, *patterns))
    prefixes = [pattern for pattern in patterns if _is_a_prefix_or_glob(pattern)]
    held = list_refs(root, *prefixes) if prefixes else []
    for ref in patterns:
        if not _is_a_prefix_or_glob(ref):
            sha = find_ref_sha(root, ref, reader=reader)
            if sha is not None:
                held.append((ref, sha))
    return RefSnapshot(held)


def _is_a_prefix_or_glob(pattern: str) -> bool:
    return pattern.endswith("/") or any(character in pattern for character in "*?[")


def find_ref_sha(root: Path, ref: str, *, reader: GitReader | None = None) -> str | None:
    # subprocess raises ValueError on an embedded NUL; no ref can contain one.
    if "\x00" in ref:
        return None
    if reader is not None:
        return reader.find_object_name(ref)
    output = _run_git(["rev-parse", "--verify", "--quiet", ref], cwd=root, on_error_raise=False)
    return output.decode("utf-8").strip() or None


class RefUpdate(NamedTuple):
    ref: str
    sha: str
    expected: str = ""
    """The sha the ref must already hold, or UNBORN for one that must not exist."""


def update_refs(root: Path, updates: list[RefUpdate], *, writer: GitWriter | None = None) -> None:
    """Point every ref at its sha, or none of them.

    Refs that only mean something together - a version and the current
    pointer naming it - must not be observable apart, so they go through
    one `update-ref --stdin` transaction rather than a call each.

    Every update carries the value the ref must already hold, so a ref another
    writer moved in between fails the transaction instead of overwriting it.
    """
    _run_ref_transaction(
        root,
        [
            f"update {update.ref} {update.sha}"
            f"{'' if not update.expected else f' {update.expected}'}"
            for update in updates
        ],
        writer,
    )


def delete_refs(root: Path, refs: list[str], *, writer: GitWriter | None = None) -> None:
    """Delete every ref, or none of them. See update_refs()."""
    _run_ref_transaction(root, [f"delete {ref}" for ref in refs], writer)


def delete_ref_unless_moved(
    root: Path, ref: str, expected: str, *, writer: GitWriter | None = None
) -> None:
    """Leaves ``ref`` where another writer moved or removed it since ``expected`` was
    read."""
    try:
        _run_ref_transaction(root, [f"delete {ref} {expected}"], writer)
    except GitCommandError:
        if find_ref_sha(root, ref) == expected:
            raise


def write_packed_refs(root: Path) -> None:
    """A scan of loose refs opens one file for each ref, and git reads a loose ref before
    its packed copy, so a later save needs no pack of its own."""
    _run_git(["pack-refs", "--all"], cwd=root)


GARBAGE_COLLECTION_INTERVAL = timedelta(days=1)
GARBAGE_COLLECTION_PRUNE_WINDOW = "1.hour.ago"
"""Longer than any save takes, so gc is safe beside a writer that holds no lock."""
GARBAGE_COLLECTION_MARKER = "git-gc-ran"
"""A file under the storage root's `state/` directory; its mtime is when gc last ran."""


_REPOSITORY_SELECTION_VARIABLES = (
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_NAMESPACE",
)


def run_garbage_collection_when_due(root: Path, marker: Path) -> None:
    """A marker dated in the future counts as due."""
    if marker.exists():
        age = time.time() - marker.stat().st_mtime
        if 0 <= age <= GARBAGE_COLLECTION_INTERVAL.total_seconds():
            return
    logger.info("running git gc on %s", root)
    # GIT_DIR, so a root with no repository fails rather than gc collecting a parent's.
    # Relative to cwd: a relative root joined again would name `root/root/.git`.
    # Unset, so a variable inherited from a git hook cannot turn gc on another repository.
    _run_git(
        ["gc", f"--prune={GARBAGE_COLLECTION_PRUNE_WINDOW}", "--quiet"],
        cwd=root,
        environment={"GIT_DIR": ".git"},
        unset=_REPOSITORY_SELECTION_VARIABLES,
    )
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()


class CurrentRef(NamedTuple):
    sha: str
    updated_at: datetime
    """The author date of the commit the ref names."""

    status: str
    """The ``Status`` trailer of that commit, or ``not_run`` where it has none."""


_EVERY_CURRENT_REF = f"{REF_ROOT}/networks/*/*/current"
_CURRENT_REF_FIELDS = ("%(refname)", "%(objectname)", "%(authordate:unix)", "%(contents)")
_CURRENT_REF_FORMAT = "".join(f"{field}%00" for field in _CURRENT_REF_FIELDS)
"""The status is parsed from the whole message, not with ``%(trailers)``: git reads the
trailers of a migrated commit, whose title is empty, as its title."""


def read_current_refs(
    root: Path, refs: Sequence[str] = (_EVERY_CURRENT_REF,)
) -> dict[tuple[str, str], CurrentRef]:
    """Every network's ``current`` ref, or only ``refs``, keyed by its (project, name) path
    segments, in one ``for-each-ref``. A ref git does not hold is left out."""
    if not refs:
        return {}
    output = _run_git(["for-each-ref", f"--format={_CURRENT_REF_FORMAT}", *refs], cwd=root).decode(
        "utf-8"
    )
    fields = output.split("\0")
    held: dict[tuple[str, str], CurrentRef] = {}
    for start in range(0, len(fields) - 1, len(_CURRENT_REF_FIELDS)):
        ref, sha, seconds, message = fields[start : start + len(_CURRENT_REF_FIELDS)]
        parts = ref.strip().removeprefix(f"{REF_ROOT}/networks/").split("/")
        if len(parts) == 3 and parts[2] == _CURRENT_REF and seconds:
            updated_at = datetime.fromtimestamp(int(seconds), UTC)
            held[parts[0], parts[1]] = CurrentRef(sha, updated_at, _parse_status(message))
    return held


def _parse_status(message: str) -> str:
    trailers = _parse_trailers(message.rstrip("\n").split("\n"))[1]
    return trailers.get(_STATUS_TRAILER, _DEFAULT_STATUS)


def read_blobs_at_paths(
    root: Path, entries: Sequence[tuple[str, str]], *, reader: GitReader | None = None
) -> list[bytes | None]:
    """The blob each (commit, path) names, in the order given, in one ``cat-file --batch``.
    None for an entry git cannot find."""
    if not entries:
        return []
    if reader is not None:
        return [_find_content(reader, f"{commit_sha}:{path}") for commit_sha, path in entries]
    payload = "".join(f"{commit_sha}:{path}\n" for commit_sha, path in entries)
    output = _run_git(["cat-file", "--batch"], cwd=root, input_bytes=payload.encode("utf-8"))
    blobs: list[bytes | None] = []
    position = 0
    for _ in entries:
        end_of_header = output.index(b"\n", position)
        header = output[position:end_of_header].split(b" ")
        position = end_of_header + 1
        if len(header) != 3:
            blobs.append(None)
            continue
        size = int(header[2])
        blobs.append(output[position : position + size])
        position += size + 1
    return blobs


def _run_git(
    args: list[str],
    *,
    cwd: Path,
    input_bytes: bytes | None = None,
    environment: Mapping[str, str] | None = None,
    unset: Sequence[str] = (),
    on_error_raise: bool = True,
) -> bytes:
    """Run `git <args>` in `cwd`, returning stdout.

    `environment`, when given, is merged on top of the current process
    environment (not a full replacement) - used to set
    GIT_AUTHOR_*/GIT_COMMITTER_* for commit_tree() without losing PATH
    and everything else a subprocess needs.
    """
    full_environment = {**os.environ, **environment} if environment is not None else None
    if unset:
        full_environment = {
            name: value
            for name, value in (full_environment or os.environ).items()
            if name not in unset
        }

    logger.debug("running git %s (cwd=%s)", " ".join(args), cwd)
    result = subprocess.run(
        _build_git_command(args),
        cwd=cwd,
        input=input_bytes,
        capture_output=True,
        env=full_environment,
    )
    if result.returncode != 0 and not on_error_raise:
        logger.debug("git %s exited %d", args[0], result.returncode)
        return b""
    _raise_when_git_failed(args, result.returncode, result.stderr)
    return result.stdout


def _find_content(reader: GitReader, revision: str) -> bytes | None:
    found = reader.read_object(revision)
    return None if found is None else found.content


def _read_object(root: Path, revision: str, reader: GitReader | None) -> bytes:
    """As ``cat-file -p`` answers a blob or a commit, raising as it does for a name git
    cannot find."""
    if reader is None:
        return _run_git(["cat-file", "-p", revision], cwd=root)
    found = reader.read_object(revision)
    if found is None:
        raise_logged(
            logger,
            GitCommandError(
                ["cat-file", "-p", revision], 128, f"Not a valid object name {revision}"
            ),
        )
    return found.content


def write_git_output(args: list[str], *, cwd: Path, destination: Path) -> None:
    """Nothing git writes becomes a Python object, which is what a partition holding a
    year of hourly values needs.
    """
    logger.debug("running git %s into %s (cwd=%s)", " ".join(args), destination, cwd)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as sink:
        result = subprocess.run(
            _build_git_command(args), cwd=cwd, stdout=sink, stderr=subprocess.PIPE
        )
    _raise_when_git_failed(args, result.returncode, result.stderr)


def _build_git_command(args: list[str]) -> list[str]:
    return [_find_exec_path_git() or _git_launcher, *args]


@lru_cache(maxsize=1)
def _find_exec_path_git() -> str | None:
    """The git binary in ``git --exec-path``, which the ``git`` on PATH may only launch:
    Git for Windows' ``bin`` and ``cmd`` ``git.exe`` start it as a second process, and
    macOS's ``/usr/bin/git`` goes through ``xcrun``. Called directly, Git for Windows'
    binary sets the ``MSYSTEM``, ``PATH`` and ``HOME`` its launcher would."""
    try:
        result = subprocess.run([_git_launcher, "--exec-path"], capture_output=True)
    except OSError:
        return None
    if result.returncode != 0:
        return None
    exec_path = Path(result.stdout.decode("utf-8").strip()).absolute()
    binary = exec_path / ("git.exe" if os.name == "nt" else "git")
    return str(binary) if binary.is_file() else None


def _raise_when_git_failed(args: list[str], returncode: int, stderr: bytes) -> None:
    logger.debug("git %s exited %d", args[0], returncode)
    if returncode != 0:
        message = stderr.decode("utf-8", errors="replace").strip()
        raise_logged(logger, GitCommandError(args, returncode, message))


class CommitIdentity(NamedTuple):
    name: str
    email: str


def _read_commit_identity(root: Path) -> CommitIdentity:
    """The identity to author/commit as: the machine's configured git
    user.name/user.email if both are set, else a fixed bot identity.

    Never mixes one real value with a fake one - if either is unset, both
    fall back together.
    """
    held = _read_config_values(root, r"^user\.(name|email)$")
    name, email = held.get("user.name", "").strip(), held.get("user.email", "").strip()
    if name and email:
        logger.debug("using configured git identity %s <%s>", name, email)
        return CommitIdentity(name, email)

    logger.debug("falling back to bot commit identity")

    _BOT_NAME = "TZ PS Conductor"
    _BOT_EMAIL = "warehouse@transitionzero.org"
    return CommitIdentity(_BOT_NAME, _BOT_EMAIL)


def _find_config_value(root: Path, key: str) -> str | None:
    """A single git config value, or None if unset - a missing key is a
    normal outcome here, not a failure, so this bypasses _run_git()'s
    raise-on-nonzero-exit behaviour. Still logs at DEBUG around the
    subprocess call like every other git invocation in this module."""
    result = _run_git(["config", "--get", key], cwd=root, on_error_raise=False)
    value = result.decode("utf-8").strip()
    return value or None


def _read_config_values(root: Path, pattern: str, *, unset: Sequence[str] = ()) -> dict[str, str]:
    """Each key matching ``pattern`` with its last value, which is the one ``git config
    --get`` answers, in one call. Git names a key in lower case, and leaves out the
    newline when the key holds no value."""
    output = _run_git(
        ["config", "-z", "--get-regexp", pattern], cwd=root, on_error_raise=False, unset=unset
    ).decode("utf-8")
    values: dict[str, str] = {}
    for entry in output.split("\0"):
        if entry:
            key, _, value = entry.partition("\n")
            values[key] = value
    return values


def write_object(root: Path, data: bytes, *, writer: GitWriter | None = None) -> str:
    if writer is not None:
        return writer.write_blob(data)
    return _run_git(["hash-object", "-w", "--stdin"], cwd=root, input_bytes=data).decode().strip()


HASH_PROCESS_CAP = 4
"""The most ``hash-object`` processes a call starts when nothing says how many.

A cap is necessary because a container's ``--cpus`` is a time quota that no CPU count
reports, so a two-core share of a 64-core host would otherwise start 64 processes."""

_SMALLEST_HASH_CHUNK = 8
"""Fewer paths than this go to one process, which starts no process the copies do not pay
for."""


def calculate_default_hash_process_count() -> int:
    """``process_cpu_count`` is the one to read: it answers how many CPUs this process may
    use, where ``cpu_count`` ignores an affinity mask and answers the machine's."""
    return max(1, min(HASH_PROCESS_CAP, os.process_cpu_count() or 1))


def write_objects_from_files(
    root: Path, paths: Sequence[Path], process_count: int | None = None
) -> list[str]:
    """One ``hash-object`` for every path, answering in the order given. ``--no-filters``
    stores each file's own bytes whatever ``core.autocrlf`` says.

    The paths are shared over ``process_count`` processes by the bytes each one copies,
    and every answer goes back to the place its path holds. A None count takes
    ``calculate_default_hash_process_count``.

    Each object is stored uncompressed, loose or, above ``core.bigFileThreshold``,
    streamed into a pack: a series read extracts a whole partition, which
    can be over 100 MB, and inflating it costs about three times what copying it does.
    Only a partition goes through here, so the network document and every other object
    keep git's default compression. Git packs and repacks at its own level, which
    nothing in the warehouse sets or triggers."""
    if not paths:
        return []
    for path in paths:
        if not path.is_absolute() or any(character in str(path) for character in "\n\r"):
            raise ValueError(f"{path!r} cannot be passed to git on a line of its own")
    sizes = [path.stat().st_size for path in paths]
    chunks = _build_hash_chunks(sizes, process_count or calculate_default_hash_process_count())
    if len(chunks) == 1:
        return _write_objects_in_one_process(root, paths)
    with ThreadPoolExecutor(max_workers=len(chunks)) as pool:
        hashed = pool.map(
            partial(_write_objects_in_one_process, root),
            [[paths[position] for position in chunk] for chunk in chunks],
        )
    answers: list[str] = [""] * len(paths)
    for chunk, shas in zip(chunks, list(hashed), strict=True):
        for position, sha in zip(chunk, shas, strict=True):
            answers[position] = sha
    return answers


def _build_hash_chunks(sizes: Sequence[int], process_count: int) -> list[list[int]]:
    """The positions of the paths each process takes, from the byte count of each path.

    Balanced by those bytes, because the files of one attribute sit together in the list
    and are the large ones: a share by count gives one process most of the bytes. The
    largest file goes first, and each file after it to the process holding the fewest
    bytes so far.
    """
    count = min(process_count, max(1, len(sizes) // _SMALLEST_HASH_CHUNK))
    chunks: list[list[int]] = [[] for _ in range(count)]
    carried = [0] * count
    for position in sorted(range(len(sizes)), key=lambda found: (-sizes[found], found)):
        lightest = min(range(count), key=lambda chunk: carried[chunk])
        chunks[lightest].append(position)
        carried[lightest] += sizes[position]
    return [sorted(chunk) for chunk in chunks]


def _write_objects_in_one_process(root: Path, paths: Sequence[Path]) -> list[str]:
    listing = "".join(f"{path}\n" for path in paths)
    output = _run_git(
        [
            "-c",
            "core.loosecompression=0",
            "-c",
            "pack.compression=0",
            "hash-object",
            "-w",
            "--no-filters",
            "--stdin-paths",
        ],
        cwd=root,
        input_bytes=listing.encode("utf-8"),
    )
    return output.decode().split()


def list_paths_under(root: Path, commit_sha: str, directory: str) -> list[str]:
    found = _run_git(
        ["ls-tree", "-r", "--name-only", commit_sha, "--", f"{directory}/"], cwd=root
    ).decode()
    return [line for line in found.splitlines() if line]


SERIES_DIRECTORY = "series"
"""Where a version's parquet partitions sit inside its commit tree."""

_PARQUET_SUFFIX = ".parquet"

AGGREGATES_FILE = "series-aggregates.parquet"
"""Each aggregate of each series the version's partitions hold, worked out by the write
that wrote them (#2801, decision 32). A commit that writes no such file is read from its
partitions, so a version an earlier release wrote still answers."""


def write_network_tree(
    root: Path,
    name_segment: str,
    version_to_write: VersionToWrite,
    dataset: StoredSeries,
    carried_from: StoredSeries | None = None,
    kept_timesteps: tuple[int, ...] | None = None,
    sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
    run_values: Path | None = None,
    aggregates: Path | None = None,
    carried_files: Mapping[str, str] | None = None,
    hash_process_count: int | None = None,
    *,
    writer: GitWriter | None = None,
) -> str:
    """A version's document and every partition it names, as one tree, with its run
    values file when it has one. The partitions are written to ``dataset`` and left there
    for the caller, and the aggregates of those partitions to ``aggregates``.

    ``carried_files`` names the parent's partition files this version keeps, each by its
    blob sha, under its path below ``SERIES_DIRECTORY``. The caller has narrowed
    ``version_to_write`` to the series the other files hold, so the two sets together are
    every file the document names.

    Each partition is a blob git reads off a file, so no partition's bytes are ever
    held in this process.

    The document has to serialize the same way every time: git only compresses a
    version history when equal content gives equal bytes, and only reports a small
    change as a small diff when the text moves as little as the content did. That is
    why `NetworkModel` orders its components and `indent=2` stays.
    """
    dataset.write(
        version_to_write.series_values,
        version_to_write.series_to_copy_from_update,
        SeriesToCopy.build_if_any(
            carried_from,
            version_to_write.series_to_copy_from_previous_version,
            kept_timesteps,
            sources,
        ),
        build_document_group_plan(version_to_write.document),
    )
    partitions = dataset.list_files()
    entries = {
        f"{name_segment}.json": write_object(
            root, _serialize_document(version_to_write.document), writer=writer
        )
    }
    entries.update(
        {f"{SERIES_DIRECTORY}/{name}": blob_sha for name, blob_sha in (carried_files or {}).items()}
    )
    names = [f"{SERIES_DIRECTORY}/{dataset.build_relative_name(file)}" for file in partitions]
    _validate_no_written_file_is_carried(names, carried_files or {})
    files = list(partitions)
    if run_values is not None:
        names.append(build_run_values_file_name(version_to_write.document))
        files.append(run_values)
    if aggregates is not None and write_stored_aggregates(dataset, aggregates, dataset.limits):
        names.append(AGGREGATES_FILE)
        files.append(aggregates)
    entries.update(
        zip(names, write_objects_from_files(root, files, hash_process_count), strict=True)
    )
    return write_tree(root, entries, writer=writer)


def _validate_no_written_file_is_carried(
    names: list[str], carried_files: Mapping[str, str]
) -> None:
    """A written file of a carried name would replace the carried entry, and the version
    would hold the written rows alone where the document names both. The save fails here
    rather than committing a version that is short of numbers."""
    carried = {f"{SERIES_DIRECTORY}/{name}" for name in carried_files}
    clashing = sorted(carried.intersection(names))
    if clashing:
        raise_logged(
            logger,
            GitCommandError(
                ["write-tree"],
                1,
                f"{len(clashing)} carried files were written again: {clashing[0]}",
            ),
        )


def write_network_tree_over_partitions(
    root: Path,
    name_segment: str,
    document: dict[str, Any],
    partitions_from: str,
    *,
    keeps_run_values: bool = False,
    reader: GitReader | None = None,
    writer: GitWriter | None = None,
) -> str:
    """A version's document and the partitions of commit ``partitions_from`` it still
    names, each carried by its blob sha, so no partition is read or written. ``document``
    must name no partition that commit does not hold. ``keeps_run_values`` carries that
    commit's run values file the same way."""
    wanted = parse_partition_pairs(document)
    entries = {
        f"{name_segment}.json": write_object(root, _serialize_document(document), writer=writer)
    }
    for path, blob_sha in list_blobs_under(root, partitions_from, SERIES_DIRECTORY, reader=reader):
        if parse_partition_pair(path[len(SERIES_DIRECTORY) + 1 :]) in wanted:
            entries[path] = blob_sha
    if keeps_run_values:
        held = find_run_values_sha(root, partitions_from, reader=reader)
        if held is not None:
            entries[build_run_values_file_name(document)] = held
    # The partitions are this commit's, so their aggregates are too. A row for a series
    # this document no longer names is never read, because a read asks by the series the
    # document holds.
    aggregates = find_aggregates_sha(root, partitions_from, reader=reader)
    if aggregates is not None:
        entries[AGGREGATES_FILE] = aggregates
    return write_tree(root, entries, writer=writer)


def _serialize_document(document: dict[str, Any]) -> bytes:
    return (json.dumps(document, indent=2) + "\n").encode("utf-8")


def list_blobs_under(
    root: Path, commit_sha: str, directory: str, *, reader: GitReader | None = None
) -> list[tuple[str, str]]:
    """Each file under ``directory`` as its path and blob sha."""
    if reader is not None:
        return _list_blobs_in_tree(reader, f"{commit_sha}:{directory}", directory)
    found = _run_git(["ls-tree", "-r", "-z", commit_sha, "--", f"{directory}/"], cwd=root)
    blobs = []
    for entry in found.decode("utf-8").split("\0"):
        if entry:
            header, path = entry.split("\t", 1)
            blobs.append((path, header.split(" ")[2]))
    return blobs


def list_series_file_names(root: Path, commit_sha: str, reader: GitReader | None) -> frozenset[str]:
    """The commit's parquet files under ``SERIES_DIRECTORY``, each relative to it."""
    return frozenset(
        path.removeprefix(f"{SERIES_DIRECTORY}/")
        for path, _ in list_blobs_under(root, commit_sha, SERIES_DIRECTORY, reader=reader)
        if path.endswith(_PARQUET_SUFFIX)
    )


def write_tree(root: Path, entries: Mapping[str, str], *, writer: GitWriter | None = None) -> str:
    """The scratch ``GIT_INDEX_FILE`` is what keeps the repository's real index
    untouched."""
    for name in entries:
        if any(character in name for character in ("\n", "\r", "\t", "\0")):
            raise ValueError(f"{name!r} is not a valid git tree entry name")
    if writer is not None:
        return writer.write_tree(entries)
    listing = "".join(f"100644 {blob_sha}\t{name}\0" for name, blob_sha in sorted(entries.items()))
    with tempfile.TemporaryDirectory() as scratch:
        environment = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        _run_git(
            ["update-index", "-z", "--index-info"],
            cwd=root,
            input_bytes=listing.encode("utf-8"),
            environment=environment,
        )
        return _run_git(["write-tree"], cwd=root, environment=environment).decode().strip()


class TreeEntry(NamedTuple):
    mode: str
    kind: str
    sha: str
    name: str


def list_tree_entries(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> list[TreeEntry]:
    """The top level of the commit's tree, so a subtree is carried by its own sha."""
    if reader is not None:
        found = reader.read_object(f"{commit_sha}^{{tree}}")
        if found is None:
            raise_logged(
                logger, GitCommandError(["ls-tree", commit_sha], 128, f"Not a tree {commit_sha}")
            )
        return parse_tree(found.content)
    output = _run_git(["ls-tree", commit_sha], cwd=root).decode("utf-8")
    entries = []
    for line in output.splitlines():
        header, name = line.split("\t", 1)
        mode, kind, sha = header.split(" ")
        entries.append(TreeEntry(mode, kind, sha, name))
    return entries


_KIND_BY_MODE = {"40000": "tree", "160000": "commit"}


def parse_tree(content: bytes) -> list[TreeEntry]:
    """Git's own tree format, ``<mode> <name>\\0<20-byte id>`` for each entry. The mode is
    padded to the six digits ``ls-tree`` prints."""
    entries = []
    position = 0
    while position < len(content):
        space = content.index(b" ", position)
        end_of_name = content.index(b"\0", space)
        mode = content[position:space].decode("ascii")
        name = content[space + 1 : end_of_name].decode("utf-8")
        sha = content[end_of_name + 1 : end_of_name + 21].hex()
        entries.append(TreeEntry(mode.rjust(6, "0"), _KIND_BY_MODE.get(mode, "blob"), sha, name))
        position = end_of_name + 21
    return entries


def _list_blobs_in_tree(reader: GitReader, revision: str, path: str) -> list[tuple[str, str]]:
    """As ``ls-tree -r``: every entry that is not a tree, below ``revision``. A path that
    names no tree holds none."""
    found = reader.read_object(revision)
    if found is None or found.kind != "tree":
        return []
    blobs = []
    for entry in parse_tree(found.content):
        entry_path = f"{path}/{entry.name}"
        if entry.kind == "tree":
            blobs.extend(_list_blobs_in_tree(reader, entry.sha, entry_path))
        else:
            blobs.append((entry_path, entry.sha))
    return blobs


def write_tree_from_entries(
    root: Path, entries: list[TreeEntry], *, writer: GitWriter | None = None
) -> str:
    if writer is not None:
        return writer.write_flat_tree([(each.mode, each.name, each.sha) for each in entries])
    listing = "".join(f"{each.mode} {each.kind} {each.sha}\t{each.name}\n" for each in entries)
    return _run_git(["mktree"], cwd=root, input_bytes=listing.encode("utf-8")).decode().strip()


def _build_message(
    title: str,
    description: str,
    version_number: int,
    authoring_run_id: str | None,
    status: str,
    written_at: datetime,
    authoring_attempt_id: str | None = None,
    copied_from: CopiedFrom | None = None,
    restored_from: str | None = None,
    authoring_import_id: str | None = None,
    authoring_step: AuthoringStep | None = None,
) -> str:
    parts = [title]
    if description:
        parts.append("")
        parts.append(description)
    parts.append("")
    if authoring_run_id is not None:
        parts.append(f"{_AUTHORING_RUN_TRAILER}: {authoring_run_id}")
    if authoring_attempt_id is not None:
        parts.append(f"{_AUTHORING_ATTEMPT_TRAILER}: {authoring_attempt_id}")
    if copied_from is not None:
        parts.append(f"{_COPIED_FROM_PROJECT_TRAILER}: {copied_from.project}")
        parts.append(f"{_COPIED_FROM_NETWORK_TRAILER}: {copied_from.network}")
        parts.append(f"{_COPIED_FROM_VERSION_TRAILER}: {copied_from.version_id}")
    if restored_from is not None:
        parts.append(f"{_RESTORED_FROM_TRAILER}: {restored_from}")
    if authoring_import_id is not None:
        parts.append(f"{_AUTHORING_IMPORT_TRAILER}: {authoring_import_id}")
    if authoring_step is not None:
        parts.append(f"{_AUTHORING_WORKFLOW_RUN_TRAILER}: {authoring_step.workflow_run_id}")
        parts.append(f"{_AUTHORING_STEP_TRAILER}: {authoring_step.step_key}")
    parts.append(f"{_STATUS_TRAILER}: {status}")
    parts.append(f"{_WRITTEN_AT_TRAILER}: {written_at.isoformat()}")
    parts.append(f"{_VERSION_NUMBER_TRAILER}: {version_number}")
    return "\n".join(parts) + "\n"


def _commit_tree(
    root: Path,
    tree_sha: str,
    parent_sha: str | None,
    title: str,
    description: str,
    version_number: int,
    author_date: datetime | None = None,
    authoring_run_id: str | None = None,
    status: str = _DEFAULT_STATUS,
    authoring_attempt_id: str | None = None,
    copied_from: CopiedFrom | None = None,
    restored_from: str | None = None,
    identity: CommitIdentity | None = None,
    authoring_import_id: str | None = None,
    authoring_step: AuthoringStep | None = None,
    writer: GitWriter | None = None,
) -> str:
    """Create a commit. `author_date`, when given, pins both the author
    and committer timestamp (used by migration to preserve an imported
    version's original created_at instead of stamping "now"); omitted,
    git stamps the current time as usual. `identity`, omitted, is read from git's
    config now."""
    name, email = identity or _read_commit_identity(root)
    pinned = _as_utc(author_date)
    written_at = pinned or datetime.now(UTC)
    message = _build_message(
        title,
        description,
        version_number,
        authoring_run_id,
        status,
        written_at,
        authoring_attempt_id,
        copied_from,
        restored_from,
        authoring_import_id,
        authoring_step,
    )
    # commit-tree refuses a message holding a NUL, and dates an unpinned commit from the
    # environment when it holds a date.
    if (
        writer is not None
        and is_writable_identity(name, email)
        and "\0" not in message
        and (pinned is not None or not any(variable in os.environ for variable in _DATE_VARIABLES))
    ):
        return writer.write_commit(
            build_commit_content(
                tree_sha,
                parent_sha,
                name,
                email,
                int(written_at.timestamp()),
                message.encode("utf-8"),
            )
        )
    args = ["commit-tree", tree_sha]
    if parent_sha is not None:
        args += ["-p", parent_sha]
    environment = {
        "GIT_AUTHOR_NAME": name,
        "GIT_AUTHOR_EMAIL": email,
        "GIT_COMMITTER_NAME": name,
        "GIT_COMMITTER_EMAIL": email,
    }
    if pinned is not None:
        stamp = f"{int(pinned.timestamp())} +0000"
        environment["GIT_AUTHOR_DATE"] = stamp
        environment["GIT_COMMITTER_DATE"] = stamp
    return (
        _run_git(args, cwd=root, input_bytes=message.encode("utf-8"), environment=environment)
        .decode()
        .strip()
    )


@dataclass(frozen=True)
class CommitMetadata:
    title: str
    description: str
    version_number: int
    created_at: datetime
    written_at: datetime
    """When the commit was written, to the microsecond. ``created_at`` is the author
    date, which git holds in whole seconds; order versions by this instead."""

    parent_sha: str | None
    authoring_run_id: str | None
    status: str
    authoring_attempt_id: str | None
    copied_from: CopiedFrom | None = None
    restored_from: str | None = None
    authoring_import_id: str | None = None
    authoring_step: AuthoringStep | None = None


def read_commit_metadata(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> CommitMetadata:
    raw = _read_object(root, commit_sha, reader).decode("utf-8")
    header, _, message = raw.partition("\n\n")
    parent_sha: str | None = None
    author_line = ""
    for line in header.splitlines():
        if line.startswith("parent "):
            parent_sha = line.removeprefix("parent ").strip()
        elif line.startswith("author "):
            author_line = line.removeprefix("author ").strip()
    parsed = _parse_message(message)
    created_at = _parse_author_timestamp(author_line)
    return CommitMetadata(
        title=parsed.title,
        description=parsed.description,
        version_number=parsed.version_number,
        created_at=created_at,
        written_at=parsed.written_at or created_at,
        parent_sha=parent_sha,
        authoring_run_id=parsed.authoring_run_id,
        status=parsed.status,
        authoring_attempt_id=parsed.authoring_attempt_id,
        copied_from=parsed.copied_from,
        restored_from=parsed.restored_from,
        authoring_import_id=parsed.authoring_import_id,
        authoring_step=parsed.authoring_step,
    )


@dataclass(frozen=True)
class _ParsedMessage:
    title: str
    description: str
    version_number: int
    authoring_run_id: str | None
    status: str
    written_at: datetime | None = None
    authoring_attempt_id: str | None = None
    copied_from: CopiedFrom | None = None
    restored_from: str | None = None
    authoring_import_id: str | None = None
    authoring_step: AuthoringStep | None = None


def _parse_message(message: str) -> _ParsedMessage:
    """Reverse of _build_message()."""
    body_lines, trailers = _parse_trailers(message.rstrip("\n").split("\n"))
    version_number = int(trailers[_VERSION_NUMBER_TRAILER])
    authoring_run_id = trailers.get(_AUTHORING_RUN_TRAILER)
    attempt_id = trailers.get(_AUTHORING_ATTEMPT_TRAILER)
    status = trailers.get(_STATUS_TRAILER, _DEFAULT_STATUS)
    written_at = _parse_written_at(trailers.get(_WRITTEN_AT_TRAILER))
    copied_from = _parse_copied_from(trailers)
    restored_from = trailers.get(_RESTORED_FROM_TRAILER)
    authoring_import_id = trailers.get(_AUTHORING_IMPORT_TRAILER)
    authoring_step = _parse_authoring_step(trailers)
    if body_lines and body_lines[-1] == "":
        body_lines = body_lines[:-1]
    if not body_lines:
        return _ParsedMessage(
            "",
            "",
            version_number,
            authoring_run_id,
            status,
            written_at,
            attempt_id,
            copied_from,
            restored_from,
            authoring_import_id,
            authoring_step,
        )
    description_lines = body_lines[1:]
    if description_lines and description_lines[0] == "":
        description_lines = description_lines[1:]
    return _ParsedMessage(
        body_lines[0],
        "\n".join(description_lines),
        version_number,
        authoring_run_id,
        status,
        written_at,
        attempt_id,
        copied_from,
        restored_from,
        authoring_import_id,
        authoring_step,
    )


def _parse_authoring_step(trailers: Mapping[str, str]) -> AuthoringStep | None:
    if _AUTHORING_STEP_TRAILER not in trailers:
        return None
    return AuthoringStep(
        workflow_run_id=trailers[_AUTHORING_WORKFLOW_RUN_TRAILER],
        step_key=trailers[_AUTHORING_STEP_TRAILER],
    )


def _parse_copied_from(trailers: Mapping[str, str]) -> CopiedFrom | None:
    if _COPIED_FROM_VERSION_TRAILER not in trailers:
        return None
    return CopiedFrom(
        project=trailers.get(_COPIED_FROM_PROJECT_TRAILER, ""),
        network=trailers.get(_COPIED_FROM_NETWORK_TRAILER, ""),
        version_id=VersionId(trailers[_COPIED_FROM_VERSION_TRAILER]),
    )


def _parse_written_at(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        return _as_utc(datetime.fromisoformat(value))
    except ValueError:
        logger.warning("ignoring unreadable %s trailer %r", _WRITTEN_AT_TRAILER, value)
        return None


def _whole_second(value: datetime) -> int:
    """Seconds since the epoch, reading a naive stamp as UTC.

    ``datetime.timestamp`` reads a naive stamp as local time, so east of UTC a naive
    09:00 compares equal to an aware 00:00Z and the import skips the commit that
    carries ``updated_at``.
    """
    return int(value.replace(tzinfo=value.tzinfo or UTC).timestamp())


def _as_utc(value: datetime | None) -> datetime | None:
    # created_at, which this is sorted beside and falls back to, is always aware, and a
    # stored timestamp can be naive: comparing the two raises.
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def _parse_trailers(lines: list[str]) -> tuple[list[str], dict[str, str]]:
    known = (
        _VERSION_NUMBER_TRAILER,
        _AUTHORING_RUN_TRAILER,
        _AUTHORING_ATTEMPT_TRAILER,
        _RESTORED_FROM_TRAILER,
        _AUTHORING_IMPORT_TRAILER,
        _AUTHORING_WORKFLOW_RUN_TRAILER,
        _AUTHORING_STEP_TRAILER,
        _STATUS_TRAILER,
        _WRITTEN_AT_TRAILER,
        _COPIED_FROM_PROJECT_TRAILER,
        _COPIED_FROM_NETWORK_TRAILER,
        _COPIED_FROM_VERSION_TRAILER,
    )
    found: dict[str, str] = {}
    body = list(lines)
    while body:
        matched = next((trailer for trailer in known if body[-1].startswith(f"{trailer}: ")), None)
        if matched is None:
            break
        found[matched] = body[-1][len(matched) + 2 :]
        body = body[:-1]
    return body, found


def _read_root_commit(root: Path, commit_sha: str) -> str:
    """The first commit reachable from ``commit_sha``. Every version of a record descends
    from it, whichever tip is current, so its author date is when the record was created.
    """
    output = _run_git(["rev-list", "--max-parents=0", commit_sha], cwd=root).decode("utf-8")
    return output.split()[0]


def _parse_author_timestamp(author_line: str) -> datetime:
    """`author_line` is `<name> <email> <unix-seconds> <tz-offset>`."""
    parts = author_line.rsplit(" ", 2)
    return datetime.fromtimestamp(int(parts[-2]), tz=UTC)


def load_network_from_commit(
    reads: CachedReads, name_segment: str, commit_sha: str, limits: DuckdbLimits
) -> NetworkModel:
    """The segments in a ref are one-way, so names come from the stored network."""
    document = read_document_with_added_figures(
        reads.root,
        commit_sha,
        json.loads(reads.read_blob_at_path(commit_sha, f"{name_segment}.json")),
        reader=reads.reader,
    )
    if not holds_a_partition(document):
        return parse_stored_network(document, {})
    with tempfile.TemporaryDirectory() as scratch:
        dataset = extract_series(reads.root, commit_sha, Path(scratch), limits)
        return parse_stored_network(document, dataset.read())


def extract_series(
    root: Path,
    commit_sha: str,
    scratch: Path,
    limits: DuckdbLimits,
    wanted: Collection[tuple[str, str]] | None = None,
    files: Collection[str] | None = None,
) -> StoredSeries:
    """Whatever this commit holds under the series directory, as files.

    git writes each blob straight to disk, so one partition never has to be held in
    memory, let alone all of them.

    ``wanted`` holds the ``(component_type, attribute)`` pairs to extract, which is how a
    caller avoids paying for the parent's output partitions when it has already dropped
    them. A pair the caller supplies but the commit does not hold costs nothing, so a
    superset is safe and a subset is not. ``files`` narrows further, to named files below
    the series directory, and the same rule holds for it.
    """
    dataset = StoredSeries(scratch / SERIES_DIRECTORY, limits)
    destinations = {}
    for path in list_paths_under(root, commit_sha, SERIES_DIRECTORY):
        relative = path[len(SERIES_DIRECTORY) + 1 :]
        if wanted is not None and parse_partition_pair(relative) not in wanted:
            continue
        if files is not None and relative not in files:
            continue
        destinations[path] = dataset.build_path(relative)
    extract_blobs(root, commit_sha, destinations)
    return dataset


def extract_series_holding(
    root: Path,
    commit_sha: str,
    scratch: Path,
    limits: DuckdbLimits,
    lengths: Mapping[SeriesIdentity, int],
) -> StoredSeries:
    """``extract_series`` for only the files of this commit that
    ``StoredSeries.list_files_holding`` opens for ``lengths``, among the partitions those
    series lie in. A file outside the hive layout is not extracted, as ``extract_series``
    given ``wanted`` extracts none."""
    pairs = {build_partition_pair(identity) for identity in lengths}
    partitions = build_partition_files(
        _list_series_files_of(root, commit_sha, pairs), list(lengths)
    )
    dataset = StoredSeries(scratch / SERIES_DIRECTORY, limits)
    narrowed = {name for partition in partitions.values() for name in partition.narrowed}
    extract_blobs(root, commit_sha, _build_series_destinations(dataset, narrowed))
    short = dataset.list_short_partitions(partitions, lengths)
    rest = set(list_files_to_read(partitions, short)) - narrowed
    extract_blobs(root, commit_sha, _build_series_destinations(dataset, rest))
    return dataset


def _list_series_files_of(
    root: Path, commit_sha: str, pairs: Collection[tuple[str, str]]
) -> list[str]:
    relatives = [
        path[len(SERIES_DIRECTORY) + 1 :]
        for path in list_paths_under(root, commit_sha, SERIES_DIRECTORY)
    ]
    return [relative for relative in relatives if parse_partition_pair(relative) in pairs]


def _build_series_destinations(dataset: StoredSeries, relatives: Iterable[str]) -> dict[str, Path]:
    return {
        f"{SERIES_DIRECTORY}/{relative}": dataset.build_path(relative) for relative in relatives
    }


def extract_blobs(root: Path, commit_sha: str, destinations: Mapping[str, Path]) -> None:
    """Every named entry of the commit, written to its destination by one git process.

    One process for them all, not one for every entry: starting git costs about 14 ms
    (#2625), and a split partition would pay that once for each of its files. The bytes
    go straight from the pipe to the file, so no blob is held in this process.
    """
    if not destinations:
        return
    for destination in destinations.values():
        destination.parent.mkdir(parents=True, exist_ok=True)
    names = list(destinations)
    listing = "".join(f"{commit_sha}:{name}\n" for name in names)
    command = _build_git_command(["cat-file", "--batch"])
    logger.debug("running git cat-file --batch for %d entries (cwd=%s)", len(names), root)
    # A file for stderr, not a pipe: nothing drains it until the last blob is read, and a
    # git that traces would fill a pipe and stop before it answered.
    with TemporaryFile() as errors:
        try:
            with subprocess.Popen(
                command, cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors
            ) as process:
                assert process.stdin is not None and process.stdout is not None
                writer = threading.Thread(
                    target=_write_batch_request, args=(process.stdin, listing.encode("utf-8"))
                )
                writer.start()
                try:
                    for name in names:
                        _read_batch_blob(process.stdout, name, destinations[name])
                except BaseException:
                    # The writer blocks on a stdin git has stopped reading, because nothing
                    # drains stdout any more. Killing git closes both pipes and frees it.
                    process.kill()
                    raise
                finally:
                    writer.join()
        except GitCommandError as failure:
            raise_logged(
                logger,
                GitCommandError(
                    failure.command, failure.returncode, _add_git_errors(failure.stderr, errors)
                ),
            )
        # Read once the process block has waited: git writes its last word as it stops.
        errors.seek(0)
        _raise_when_git_failed(["cat-file", "--batch"], process.returncode, errors.read())


def _add_git_errors(message: str, errors: IO[bytes]) -> str:
    """What git wrote to stderr, which the kill above would otherwise discard."""
    errors.seek(0)
    written = errors.read().decode("utf-8", errors="replace").strip()
    return f"{message}: {written}" if written else message


def _write_batch_request(stdin: IO[bytes], request: bytes) -> None:
    """On its own thread, because git writes the first blob before it has read the last
    request line, and a pipe that fills would then deadlock."""
    try:
        stdin.write(request)
        stdin.flush()
    except BrokenPipeError:
        pass
    finally:
        stdin.close()


_BATCH_CHUNK_BYTES = 1024 * 1024


def _read_batch_blob(stdout: IO[bytes], name: str, destination: Path) -> None:
    header = stdout.readline().decode("utf-8", errors="replace").strip()
    parts = header.split(" ")
    if len(parts) != 3 or parts[1] != "blob":
        raise_logged(
            logger, GitCommandError(["cat-file", "--batch"], 1, f"{name} answered {header!r}")
        )
    remaining = int(parts[2])
    with destination.open("wb") as sink:
        while remaining:
            block = stdout.read(min(remaining, _BATCH_CHUNK_BYTES))
            if not block:
                raise_logged(
                    logger,
                    GitCommandError(["cat-file", "--batch"], 1, f"{name} ended short"),
                )
            sink.write(block)
            remaining -= len(block)
    if stdout.read(1) != b"\n":
        raise_logged(
            logger,
            GitCommandError(["cat-file", "--batch"], 1, f"{name} did not end with a newline"),
        )


def find_run_values(root: Path, commit_sha: str, scratch: Path) -> Path | None:
    """The version's run values file, extracted into ``scratch``, or None when the version
    holds none."""
    blob_sha = find_run_values_sha(root, commit_sha)
    if blob_sha is None:
        return None
    return extract_blob(root, blob_sha, scratch / RUN_VALUES_FILE)


def extract_blob(root: Path, blob_sha: str, destination: Path) -> Path:
    write_git_output(["cat-file", "-p", blob_sha], cwd=root, destination=destination)
    return destination


def find_aggregates_sha(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> str | None:
    """An empty file in the ref answers as no file: a write that could not group the
    version's values writes one to say that it tried."""
    in_tree = _find_aggregates_tree_sha(root, commit_sha, reader=reader)
    if in_tree is not None:
        return in_tree
    held = find_aggregates_ref_sha(root, commit_sha, reader=reader)
    if held == UNBORN or _read_object_size(root, held, reader=reader) == 0:
        return None
    return held


def _find_aggregates_tree_sha(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> str | None:
    return next(
        (
            entry.sha
            for entry in list_tree_entries(root, commit_sha, reader=reader)
            if entry.kind == "blob" and entry.name == AGGREGATES_FILE
        ),
        None,
    )


def _read_object_size(root: Path, sha: str, *, reader: GitReader | None = None) -> int:
    """Asked of git rather than read off the object, which holds a row for every series
    of the version. A missing object answers 0, as a version holding no aggregates does."""
    if reader is not None:
        return reader.find_object_size(sha) or 0
    return int(_run_git(["cat-file", "-s", sha], cwd=root).strip())


def find_aggregates(
    root: Path, commit_sha: str, scratch: Path, *, reader: GitReader | None = None
) -> Path | None:
    """The version's stored aggregates, extracted into ``scratch``, or None where the
    version holds none."""
    blob_sha = find_aggregates_sha(root, commit_sha, reader=reader)
    if blob_sha is None:
        return None
    return extract_blob(root, blob_sha, scratch / AGGREGATES_FILE)


def build_run_values_file_name(document: Mapping[str, Any]) -> str:
    """The tree entry ``document``'s version keeps its run values under."""
    return RUN_VALUES_BY_LABEL_FILE if holds_a_dimension(document) else RUN_VALUES_FILE


def build_run_values_ref(commit_sha: str, *, names_labels: bool = False) -> str:
    prefix = RUN_VALUES_BY_LABEL_REFS_PREFIX if names_labels else RUN_VALUES_REFS_PREFIX
    return f"{prefix}{commit_sha}"


def build_figures_ref(commit_sha: str) -> str:
    return f"{FIGURES_REFS_PREFIX}{commit_sha}"


def write_figures_ref(
    root: Path, commit_sha: str, figures: bytes, *, expected: str, writer: GitWriter | None = None
) -> None:
    """Points the version's figures ref at ``figures``' bytes. Raises GitCommandError when
    the ref no longer holds ``expected``, which the caller read before it built them."""
    blob_sha = write_object(root, figures, writer=writer)
    update_refs(root, [RefUpdate(build_figures_ref(commit_sha), blob_sha, expected)], writer=writer)


def find_figures_ref_sha(root: Path, commit_sha: str, *, reader: GitReader | None = None) -> str:
    """The blob the version's figures ref holds, or ``UNBORN`` where it holds none."""
    return find_ref_sha(root, build_figures_ref(commit_sha), reader=reader) or UNBORN


def read_added_figures(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> dict[str, str]:
    """Each figure added to the version after its commit, by metadata key. Empty where it
    holds none, or where the blob is not the object this writes."""
    sha = find_ref_sha(root, build_figures_ref(commit_sha), reader=reader)
    if sha is None:
        return {}
    try:
        held = json.loads(read_blob(root, sha, reader=reader))
    except (GitCommandError, ValueError):
        logger.warning("the figures of commit %s cannot be read, so the version holds none", sha)
        return {}
    if not isinstance(held, dict):
        return {}
    return {str(key): str(value) for key, value in held.items()}


def read_document_with_added_figures(
    root: Path, commit_sha: str, document: dict[str, Any], *, reader: GitReader | None = None
) -> dict[str, Any]:
    """``document`` with the figures added to the version after its commit in its
    metadata. Every read of a version's document goes through here, so a figure the
    filling job worked out reads as the version's own (#2801)."""
    added = read_added_figures(root, commit_sha, reader=reader)
    if not added:
        return document
    return {**document, "metadata": {**(document.get("metadata") or {}), **added}}


def list_figures_refs_naming(
    refs: Iterable[tuple[str, str]], commit_shas: set[str]
) -> list[tuple[str, str]]:
    """As ``list_run_values_refs_naming``, for the figures added to one of ``commit_shas``."""
    return [
        (ref, sha)
        for ref, sha in refs
        if ref.startswith(FIGURES_REFS_PREFIX)
        and ref.removeprefix(FIGURES_REFS_PREFIX) in commit_shas
    ]


def build_aggregates_ref(commit_sha: str) -> str:
    return f"{AGGREGATES_REFS_PREFIX}{commit_sha}"


def write_aggregates_ref(
    root: Path, commit_sha: str, blob_sha: str, *, expected: str, writer: GitWriter | None = None
) -> None:
    """Points the version's aggregates ref at ``blob_sha``, a parquet file git already
    holds. Raises GitCommandError when the ref no longer holds ``expected``, which the
    caller read before it worked the aggregates out."""
    update_refs(
        root, [RefUpdate(build_aggregates_ref(commit_sha), blob_sha, expected)], writer=writer
    )


def find_aggregates_ref_sha(root: Path, commit_sha: str, *, reader: GitReader | None = None) -> str:
    """The blob the version's aggregates ref holds, or ``UNBORN`` where it holds none."""
    return find_ref_sha(root, build_aggregates_ref(commit_sha), reader=reader) or UNBORN


def list_aggregates_refs_naming(
    refs: Iterable[tuple[str, str]], commit_shas: set[str]
) -> list[tuple[str, str]]:
    """As ``list_run_values_refs_naming``, for the aggregates of one of ``commit_shas``."""
    return [
        (ref, sha)
        for ref, sha in refs
        if ref.startswith(AGGREGATES_REFS_PREFIX)
        and ref.removeprefix(AGGREGATES_REFS_PREFIX) in commit_shas
    ]


def build_query_answers_ref(commit_sha: str) -> str:
    return f"{QUERY_ANSWERS_REFS_PREFIX}{commit_sha}"


def write_query_answers_ref(
    root: Path, commit_sha: str, answers: bytes, *, expected: str, writer: GitWriter | None = None
) -> None:
    """Points the version's query answers ref at ``answers``' bytes. Raises GitCommandError
    when the ref no longer holds ``expected``, which the caller read before it built them."""
    blob_sha = write_object(root, answers, writer=writer)
    update_refs(
        root, [RefUpdate(build_query_answers_ref(commit_sha), blob_sha, expected)], writer=writer
    )


def discard_query_answers_ref(
    root: Path, commit_sha: str, *, writer: GitWriter | None = None
) -> None:
    delete_refs(root, [build_query_answers_ref(commit_sha)], writer=writer)


def find_query_answers_ref_sha(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> str:
    return find_ref_sha(root, build_query_answers_ref(commit_sha), reader=reader) or UNBORN


def read_added_query_answers(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> dict[str, str]:
    sha = find_ref_sha(root, build_query_answers_ref(commit_sha), reader=reader)
    if sha is None:
        return {}
    try:
        held = json.loads(read_blob(root, sha, reader=reader))
    except (GitCommandError, ValueError):
        logger.warning("the query answers blob %s cannot be read, so the version holds none", sha)
        return {}
    if not isinstance(held, dict):
        return {}
    return {str(key): str(value) for key, value in held.items()}


def list_query_answers_refs_naming(
    refs: Iterable[tuple[str, str]], commit_shas: set[str]
) -> list[tuple[str, str]]:
    """As ``list_run_values_refs_naming``, for the query answers of one of ``commit_shas``."""
    return [
        (ref, sha)
        for ref, sha in refs
        if ref.startswith(QUERY_ANSWERS_REFS_PREFIX)
        and ref.removeprefix(QUERY_ANSWERS_REFS_PREFIX) in commit_shas
    ]


def list_run_values_refs_naming(
    refs: Iterable[tuple[str, str]], commit_shas: set[str]
) -> list[tuple[str, str]]:
    """The (ref, blob sha) pairs of ``refs`` holding run values added to one of
    ``commit_shas``. A delete of those versions takes them, since no read reaches them
    after it."""
    return [
        (ref, sha)
        for ref, sha in refs
        for prefix in (RUN_VALUES_REFS_PREFIX, RUN_VALUES_BY_LABEL_REFS_PREFIX)
        if ref.startswith(prefix) and ref.removeprefix(prefix) in commit_shas
    ]


def find_run_values_sha(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> str | None:
    """The blob of the version's run values: the ref's when any were added after its
    commit, otherwise the commit's own file, or None when it holds neither."""
    held = find_run_values_blob(root, commit_sha, reader=reader)
    return None if held is None else held[1]


def find_run_values_blob(
    root: Path, commit_sha: str, *, reader: GitReader | None = None
) -> tuple[str, str] | None:
    """As ``find_run_values_sha``, with the name of the tree entry the blob belongs
    under.

    Only the names of the version's own kind are read. A build before a dimension had
    names of its own wrote every version under ``RUN_VALUES_FILE``, so that entry or its
    ref on a version that holds a dimension is not the version's measures: its rows may
    name no label, and a write beside it goes to the other ref."""
    entries = list_tree_entries(root, commit_sha, reader=reader)
    held = {
        entry.name: entry.sha
        for entry in entries
        if entry.kind == "blob" and entry.name in _RUN_VALUES_FILES
    }
    name = RUN_VALUES_BY_LABEL_FILE
    # Only the older name can belong to either kind, so only it costs a read of the
    # version's document.
    if name not in held and _holds_the_older_name(root, commit_sha, held, reader):
        name = _read_run_values_file_name(root, entries, reader)
    added = find_ref_sha(
        root,
        build_run_values_ref(commit_sha, names_labels=name == RUN_VALUES_BY_LABEL_FILE),
        reader=reader,
    )
    found = added or held.get(name)
    return None if found is None else (name, found)


_RUN_VALUES_FILE_NAMES: dict[str, str] = {}
"""By the sha of a version's document. The sha names one content in every warehouse, so
an entry never goes stale, and each lookup of a version with no dimension would otherwise
parse its whole document."""


def _holds_the_older_name(
    root: Path, commit_sha: str, held: Mapping[str, str], reader: GitReader | None
) -> bool:
    if RUN_VALUES_FILE in held:
        return True
    return find_ref_sha(root, build_run_values_ref(commit_sha), reader=reader) is not None


def _read_run_values_file_name(
    root: Path, entries: Sequence[TreeEntry], reader: GitReader | None
) -> str:
    documents = [
        entry for entry in entries if entry.kind == "blob" and entry.name.endswith(".json")
    ]
    if len(documents) != 1:
        return RUN_VALUES_FILE
    sha = documents[0].sha
    name = _RUN_VALUES_FILE_NAMES.get(sha)
    if name is None:
        name = build_run_values_file_name(json.loads(read_blob(root, sha, reader=reader)))
        if len(_RUN_VALUES_FILE_NAMES) >= _CACHED_COMMITS:
            _RUN_VALUES_FILE_NAMES.clear()
        _RUN_VALUES_FILE_NAMES[sha] = name
    return name


def list_tree_entries_with_run_values(root: Path, commit_sha: str) -> list[TreeEntry]:
    """``list_tree_entries``, with the run values file the version holds now, so a commit
    carrying the tree forward also carries the run values added after it."""
    entries = [
        entry
        for entry in list_tree_entries(root, commit_sha)
        if not (entry.kind == "blob" and entry.name in _RUN_VALUES_FILES)
    ]
    held = find_run_values_blob(root, commit_sha)
    if held is not None:
        entries.append(TreeEntry("100644", "blob", held[1], held[0]))
    return entries


def find_run_values_ref_sha(
    root: Path, commit_sha: str, *, names_labels: bool = False, reader: GitReader | None = None
) -> str:
    """The version's run values ref's sha, or UNBORN when none were added after its
    commit. ``names_labels`` is whether the version holds a dimension."""
    ref = build_run_values_ref(commit_sha, names_labels=names_labels)
    return find_ref_sha(root, ref, reader=reader) or UNBORN


def write_run_values_ref(
    root: Path,
    commit_sha: str,
    run_values: Path,
    *,
    expected: str,
    names_labels: bool = False,
    writer: GitWriter | None = None,
) -> None:
    """Points the version's run values ref at ``run_values``' bytes. Raises GitCommandError
    when the ref no longer holds ``expected``, which the caller reads before it reads the
    run values ``run_values`` was built from. ``names_labels`` is whether the version holds
    a dimension."""
    ref = build_run_values_ref(commit_sha, names_labels=names_labels)
    (blob_sha,) = write_objects_from_files(root, [run_values])
    update_refs(root, [RefUpdate(ref, blob_sha, expected)], writer=writer)


def read_blob_at_path(
    root: Path, commit_sha: str, entry_name: str, *, reader: GitReader | None = None
) -> bytes:
    return _read_object(root, f"{commit_sha}:{entry_name}", reader)


def read_blob(root: Path, sha: str, *, reader: GitReader | None = None) -> bytes:
    return _read_object(root, sha, reader)


def _read_document_blob(
    root: Path, commit_sha: str, entry_name: str, reader: GitReader | None
) -> bytes:
    """A version written before its network was renamed holds its document under the name
    it had then, so a missing entry reads the commit's one top-level document instead."""
    try:
        return read_blob_at_path(root, commit_sha, entry_name, reader=reader)
    except GitCommandError:
        if not entry_name.endswith(".json"):
            raise
    documents = [
        entry.name
        for entry in list_tree_entries(root, commit_sha, reader=reader)
        if entry.kind == "blob" and entry.name.endswith(".json")
    ]
    if len(documents) != 1:
        raise_logged(logger, CorruptRecordError(f"{root}@{commit_sha}:{entry_name}"))
    return read_blob_at_path(root, commit_sha, documents[0], reader=reader)


_CACHED_COMMITS = 1024
"""Per kind of read, per warehouse. A commit's metadata is a few hundred bytes, and
listing a network's versions reads every one."""

_CACHED_SERIES_LISTINGS = 64
"""Per warehouse. A listing holds one name for each file, and a commit can hold
thousands."""

_CACHED_DOCUMENT_BYTES = 32 * 1024 * 1024
"""Per warehouse, the total size of the documents held. A network's document holds every
series short enough to stay inline, so a count of documents would not bound memory."""

_LARGEST_CACHED_DOCUMENT = 4 * 1024 * 1024
"""A larger document is read from git every time, so one very large network cannot push
every smaller one out. At least eight documents of this size fit the budget."""


class _ReadCache[Held]:
    """Least recently read goes first. Shared by request and worker threads.

    ``measure`` gives the bytes an entry counts against the budget, which for a parsed
    document is the JSON it was parsed from rather than what it costs in memory.
    """

    def __init__(
        self,
        read: Callable[[str, str], Held],
        budget: int,
        largest: int,
        measure: Callable[[Held], int],
    ) -> None:
        self._read = read
        self._budget = budget
        self._largest = largest
        self._measure = measure
        self._held: OrderedDict[tuple[str, str], Held] = OrderedDict()
        self._held_bytes = 0
        self._lock = threading.Lock()

    def __call__(self, commit_sha: str, entry_name: str) -> Held:
        key = (commit_sha, entry_name)
        with self._lock:
            if key in self._held:
                self._held.move_to_end(key)
                return self._held[key]
        # Read outside the lock, so one slow git call does not hold up every other read.
        content = self._read(commit_sha, entry_name)
        if self._measure(content) <= self._largest:
            self._set_the_read(key, content)
        return content

    def _set_the_read(self, key: tuple[str, str], content: Held) -> None:
        with self._lock:
            if key in self._held:
                return
            self._held[key] = content
            self._held_bytes += self._measure(content)
            while self._held_bytes > self._budget:
                _, evicted = self._held.popitem(last=False)
                self._held_bytes -= self._measure(evicted)


class ParsedDocument(NamedTuple):
    """A stored document and the JSON it was parsed from, which is what a cache of them
    counts."""

    document: Mapping[str, Any]
    source_bytes: int


class CachedReads:
    """One warehouse's reads of what an object id names, which no write can change. Its
    network and project adapters share one when they share a root.

    Never add a read that resolves a ref here: another process can move the ref, and
    the cache would go on answering the object it named before. The commit identity is
    read once, so a changed git config reaches a warehouse only when it is built again.

    ``reader`` and ``writer`` belong to the warehouse that built this, which stops them
    through ``stop``. Without a reader, every read starts a git process of its own; without
    a writer, every write does.
    """

    def __init__(
        self,
        root: Path,
        parsed_document_bytes: int = PARSED_DOCUMENT_CACHE_BYTES,
        reader: GitReader | None = None,
    ) -> None:
        self.root = root
        self.reader = reader
        self.writer: GitWriter | None = None
        # Lambdas rather than `partial`, so each read looks its function up when it runs
        # and a test that patches one reaches a warehouse built before the patch.
        self._commit_metadata = lru_cache(maxsize=_CACHED_COMMITS)(
            lambda commit_sha: read_commit_metadata(root, commit_sha, reader=reader)
        )
        self._root_commits = lru_cache(maxsize=_CACHED_COMMITS)(
            lambda commit_sha: _read_root_commit(root, commit_sha)
        )
        self._blobs_at_path = _ReadCache[bytes](
            lambda commit_sha, entry_name: _read_document_blob(
                root, commit_sha, entry_name, reader
            ),
            _CACHED_DOCUMENT_BYTES,
            _LARGEST_CACHED_DOCUMENT,
            len,
        )
        self._parsed_documents = _ReadCache[ParsedDocument](
            lambda commit_sha, entry_name: _parse_document_blob(
                root, commit_sha, entry_name, reader
            ),
            parsed_document_bytes,
            # A document the whole budget cannot hold is parsed on every read.
            parsed_document_bytes,
            lambda parsed: parsed.source_bytes,
        )
        self._series_listings = lru_cache(maxsize=_CACHED_SERIES_LISTINGS)(
            lambda commit_sha: list_series_file_names(root, commit_sha, reader)
        )
        self._identity = lru_cache(maxsize=1)(lambda: _read_commit_identity(root))
        self._roots: OrderedDict[str, str] = OrderedDict()

    def read_commit_metadata(self, commit_sha: str) -> CommitMetadata:
        return self._commit_metadata(commit_sha)

    def read_root_commit_date(self, commit_sha: str) -> datetime:
        return self.read_commit_metadata(self._find_root_commit(commit_sha)).created_at

    def set_commit_root(self, commit_sha: str, parent_sha: str | None) -> None:
        """A commit's root is its parent's root, and a commit with no parent is its own
        root, so a save that records this spares every later read of it a ``rev-list``
        over the whole history."""
        root_sha = commit_sha if parent_sha is None else self._find_root_commit(parent_sha)
        self._roots[commit_sha] = root_sha
        while len(self._roots) > _CACHED_COMMITS:
            self._roots.popitem(last=False)

    def _find_root_commit(self, commit_sha: str) -> str:
        held = self._roots.get(commit_sha)
        return self._root_commits(commit_sha) if held is None else held

    def read_blob_at_path(self, commit_sha: str, entry_name: str) -> bytes:
        return self._blobs_at_path(commit_sha, entry_name)

    def read_document_at_path(self, commit_sha: str, entry_name: str) -> Mapping[str, Any]:
        """The parsed document a commit holds at that path. A commit names one tree of one
        content, so nothing invalidates this.

        Every caller shares the answer, so none may change it. Raises
        ``json.JSONDecodeError`` for content that is not JSON.
        """
        return self._parsed_documents(commit_sha, entry_name).document

    def list_series_files(self, commit_sha: str) -> frozenset[str]:
        return self._series_listings(commit_sha)

    def read_commit_identity(self) -> CommitIdentity:
        return self._identity()

    def stop(self) -> None:
        if self.reader is not None:
            self.reader.stop()
        if self.writer is not None:
            self.writer.stop()


class _SharedMapping(dict[str, Any]):
    """A dict that refuses the changes a caller makes by hand, so a reader cannot change
    what the next reader of the same commit gets.

    A ``dict`` subclass rather than a ``MappingProxyType``, because a write serialises parts
    of a document it read and ``json.dumps`` takes a dict alone. A copy of one is a plain
    dict, which a write that cuts or rebuilds a document then changes. ``dict.__init__``
    still reaches the contents, which no caller invokes by hand.
    """

    __slots__ = ()

    def _validate_no_change(self, *arguments: object, **named: object) -> NoReturn:
        raise TypeError("a stored document is shared by every reader of its commit")

    __setitem__ = _validate_no_change
    __delitem__ = _validate_no_change
    # `dict.__ior__` is its own slot, so the `update` below does not cover `|=`.
    __ior__ = _validate_no_change
    setdefault = _validate_no_change
    update = _validate_no_change
    pop = _validate_no_change
    popitem = _validate_no_change
    clear = _validate_no_change

    def __copy__(self) -> dict[str, Any]:
        return dict(self)

    def __deepcopy__(self, memo: dict[int, Any]) -> dict[str, Any]:
        return {name: deepcopy(value, memo) for name, value in self.items()}


def _parse_document_blob(
    root: Path, commit_sha: str, entry_name: str, reader: GitReader | None
) -> ParsedDocument:
    content = _read_document_blob(root, commit_sha, entry_name, reader)
    return ParsedDocument(parse_shared_document(content), len(content))


def parse_shared_document(content: bytes) -> Mapping[str, Any]:
    """A parse every reader may share. Raises ``ValueError`` for content that is not JSON."""
    # Every mapping refuses a change, because readers share this parse: a component body a
    # caller changed in place would reach every later reader of the same document. The
    # lists stay lists, because a tuple would reach a caller where another backend answers
    # a list.
    parsed: Mapping[str, Any] = json.loads(content, object_hook=_SharedMapping)
    return parsed


def build_unshared_document(shared: Mapping[str, Any]) -> dict[str, Any]:
    """A copy of the top level of a shared parse and of each list in it, because a caller
    replaces one of a document's keys, and a caller that rewrites its components appends to
    or sorts the list under that key. Each list holds the parse's own mappings, and every
    one of those refuses a change. A list inside one of them, such as an inline series'
    values, is the parse's own, and copying those would cost a pass over every number a
    version holds."""
    return {name: list(value) if type(value) is list else value for name, value in shared.items()}


def read_stored_project(reads: CachedReads, segment: str, commit_sha: str) -> StoredProject:
    return StoredProject(
        project=ProjectModel.model_validate_json(
            reads.read_blob_at_path(commit_sha, f"{segment}.json")
        ),
        created_at=reads.read_root_commit_date(commit_sha),
        updated_at=reads.read_commit_metadata(commit_sha).created_at,
    )


UNBORN = "0" * 40
"""The object id `update-ref` reads as "this ref must not exist yet"."""


def _run_ref_transaction(root: Path, commands: list[str], writer: GitWriter | None) -> None:
    if writer is not None:
        writer.run_ref_transaction(commands)
        return
    if not commands:
        return
    stdin = "".join(f"{command}\n" for command in commands)
    _run_git(["update-ref", "--stdin"], cwd=root, input_bytes=stdin.encode("utf-8"))


def build_network_current_ref(project_segment: str, name_segment: str) -> str:
    return f"{REF_ROOT}/networks/{project_segment}/{name_segment}/{_CURRENT_REF}"


def build_network_mirror_ref(project_segment: str, name_segment: str) -> str:
    return f"{REF_ROOT}/networks/{project_segment}/{name_segment}/mirror"


def build_project_mirror_ref(segment: str) -> str:
    return f"{REF_ROOT}/projects/{segment}/mirror"


class MirrorPublish(NamedTuple):
    """What one completed mirror publish recorded about itself: the version it
    published, and the mtime the mirror file was left holding.

    Both halves are load-bearing, and they answer different questions. The mtime says
    whether anything has edited the mirror since (the forward scan's question); the
    commit says whether the publish ever completed for the version git now holds (the
    reverse pass's). An mtime alone cannot tell a mirror nobody has touched from one
    a failed publish left behind a tip that moved on without it.
    """

    commit_sha: str
    mtime_ns: int


def record_mirror_publish(
    root: Path, ref: str, mtime_ns: int, commit_sha: str, *, writer: GitWriter | None = None
) -> None:
    """Record that the mirror was just published at ``commit_sha`` with this mtime.

    A plain blob a ref points straight at, the same shape the removed completed-once
    marker used, not a commit.
    """
    published = write_mirror_publish(root, mtime_ns, commit_sha, writer=writer)
    update_refs(root, [RefUpdate(ref, published)], writer=writer)


def write_mirror_publish(
    root: Path, mtime_ns: int, commit_sha: str, *, writer: GitWriter | None = None
) -> str:
    return write_object(root, f"{commit_sha} {mtime_ns}".encode(), writer=writer)


def _parse_mirror_publish(recorded: str) -> MirrorPublish | None:
    """None for anything this did not write, which is treated exactly as no marker at
    all: the scan reloads the record and republishes one rather than trusting a shape
    it cannot read."""
    parts = recorded.strip().split(" ")
    if len(parts) != 2 or not parts[1].isdigit():
        return None
    return MirrorPublish(parts[0], int(parts[1]))


def is_mirror_unchanged_since_publish(
    root: Path, ref: str, mtime_ns: int, *, reader: GitReader | None = None
) -> bool:
    """Whether the mirror file's current mtime is the one the last publish left -
    cheap, one ref read and one blob read, never the document itself.

    Deliberately blind to the commit half: this answers "has anything edited the
    mirror since", which is what decides whether there is an edit to import. Whether
    the publish completed for git's current tip is the reverse pass's question.
    """
    recorded = find_mirror_publish(root, ref, reader=reader)
    return recorded is not None and recorded.mtime_ns == mtime_ns


def find_mirror_publish(
    root: Path, ref: str, *, reader: GitReader | None = None
) -> MirrorPublish | None:
    sha = find_ref_sha(root, ref, reader=reader)
    if sha is None:
        return None
    return _parse_mirror_publish(_read_object(root, sha, reader).decode("utf-8", errors="replace"))


_CURRENT_REF = "current"
_MIRROR_REF = "mirror"
_VERSIONS_REF = "versions"


class RecordRefs(NamedTuple):
    """Every ref one record's namespace holds, split by what each means: ``current``
    names the version a reader gets, ``mirror`` records the last mirror publish, and
    ``versions`` is every version ref with the sha it points at.
    """

    current: str | None = None
    mirror: str | None = None
    versions: tuple[tuple[str, str], ...] = ()


def read_network_refs(
    root: Path, project_segment: str | None = None
) -> dict[tuple[str, str], RecordRefs]:
    """Every network git holds, or those of one project, keyed by its (project, name)
    path segments, in one ``for-each-ref`` rather than a call per record."""
    grouped: dict[tuple[str, str], RecordRefs] = {}
    prefix = f"{REF_ROOT}/networks/" + ("" if project_segment is None else f"{project_segment}/")
    for ref, sha in list_refs(root, prefix):
        parts = ref.removeprefix(f"{REF_ROOT}/networks/").split("/")
        if len(parts) < 3:
            continue
        project, name, kind = parts[0], parts[1], parts[2]
        grouped[project, name] = _build_record_refs_with(
            grouped.get((project, name)), kind, ref, sha
        )
    return grouped


def read_project_refs(root: Path) -> dict[str, RecordRefs]:
    """See ``read_network_refs``: every project git holds, keyed by its path segment."""
    grouped: dict[str, RecordRefs] = {}
    for ref, sha in list_refs(root, f"{REF_ROOT}/projects/"):
        parts = ref.removeprefix(f"{REF_ROOT}/projects/").split("/")
        if len(parts) < 2:
            continue
        grouped[parts[0]] = _build_record_refs_with(grouped.get(parts[0]), parts[1], ref, sha)
    return grouped


def _build_record_refs_with(held: RecordRefs | None, kind: str, ref: str, sha: str) -> RecordRefs:
    refs = held or RecordRefs()
    if kind == _CURRENT_REF:
        return refs._replace(current=sha)
    if kind == _MIRROR_REF:
        return refs._replace(mirror=sha)
    if kind == _VERSIONS_REF:
        return refs._replace(versions=(*refs.versions, (ref, sha)))
    return refs


def read_published_mirror_markers(
    root: Path,
    records: list[tuple[tuple[str, ...], RecordRefs]] | None = None,
    *,
    reader: GitReader | None = None,
) -> dict[tuple[str, ...], MirrorPublish]:
    """What each record's last completed mirror publish recorded, keyed by the
    record's path segments - two for a network, one for a project.

    A fixed number of git calls for the whole warehouse rather than a pair per
    record, which is what keeps rerunning the migration scan on every construction
    affordable once the mirror holds every record git does. A record with no
    ``current`` ref is left out, so a marker found here always names a record git
    actually holds.

    Pass ``records`` when the caller has already listed the refs it cares about, so
    this reads the marker blobs and lists nothing a second time.
    """
    by_marker: dict[str, list[tuple[str, ...]]] = {}
    for segments, refs in _list_every_record(root) if records is None else records:
        if refs.current is None or refs.mirror is None:
            continue
        by_marker.setdefault(refs.mirror, []).append(segments)
    contents = read_blobs(root, list(by_marker), reader=reader)
    markers: dict[tuple[str, ...], MirrorPublish] = {}
    for sha, every in by_marker.items():
        recorded = contents.get(sha)
        parsed = _parse_mirror_publish(recorded) if recorded is not None else None
        if parsed is None:
            continue
        for segments in every:
            markers[segments] = parsed
    return markers


def _list_every_record(root: Path) -> list[tuple[tuple[str, ...], RecordRefs]]:
    return [
        *read_network_refs(root).items(),
        *(((segment,), refs) for segment, refs in read_project_refs(root).items()),
    ]


def read_blobs(root: Path, shas: list[str], *, reader: GitReader | None = None) -> dict[str, str]:
    """The contents of every sha, in one ``cat-file --batch``. A sha git cannot find
    is left out rather than raising: a ref read a moment ago can name an object a
    concurrent prune has since removed."""
    if not shas:
        return {}
    if reader is not None:
        found = {sha: _find_content(reader, sha) for sha in shas}
        return {
            sha: content.decode("utf-8", errors="replace")
            for sha, content in found.items()
            if content is not None
        }
    payload = "\n".join(shas) + "\n"
    output = _run_git(["cat-file", "--batch"], cwd=root, input_bytes=payload.encode("utf-8"))
    return _parse_batch(output)


def _parse_batch(output: bytes) -> dict[str, str]:
    """`<sha> <type> <size>\\n<contents>\\n` per object, or `<sha> missing\\n`. The
    size is in bytes and the contents are not escaped, so the body has to be taken
    by length rather than by splitting on newlines."""
    contents: dict[str, str] = {}
    position = 0
    while position < len(output):
        end_of_header = output.find(b"\n", position)
        if end_of_header == -1:
            break
        header = output[position:end_of_header].decode("utf-8").split(" ")
        position = end_of_header + 1
        if len(header) < 3:
            continue
        sha, size = header[0], int(header[2])
        # Tolerant, like the single-blob read in is_mirror_unchanged_since_publish: the
        # ref decides which blob this is, so its bytes are only as trustworthy as the
        # ref. `_parse_mirror_publish` already answers None for a payload nothing here
        # wrote, and raising in front of it would fail construction instead.
        contents[sha] = output[position : position + size].decode("utf-8", errors="replace")
        position += size + 1
    return contents


def _migrate_if_needed(root: Path, reads: CachedReads) -> None:
    """Import any NON_VERSIONED record git does not hold a ref for yet.

    Runs every time, not once: a root can move back to NON_VERSIONED and gain new
    records between one construction and the next, and a completed-once marker would
    hide those from every later construction. Cheap to repeat regardless - see
    `_migrate_network_file`.
    """
    network_files = list_network_record_paths(root)
    project_files = list_project_record_paths(root)
    if not network_files and not project_files:
        logger.debug("no pre-existing warehouse files to migrate")
        return

    _migrate_all(root, network_files, project_files, reads)


def _migrate_all(
    root: Path, network_files: list[Path], project_files: list[Path], reads: CachedReads
) -> None:
    published = read_published_mirror_markers(root)
    imported_networks = sum(
        _migrate_network_file(root, path, published, reads) for path in network_files
    )
    imported_projects = sum(_migrate_project_file(root, path, published) for path in project_files)
    if imported_networks or imported_projects:
        logger.info(
            "migrated %d network(s) and %d project(s) into git at %s",
            imported_networks,
            imported_projects,
            root,
        )


def _validate_string(value: object) -> str:
    """``value`` as the ``str`` the record was supposed to hold, as a TypeError the
    caller's own corrupt-record guard already catches."""
    if not isinstance(value, str):
        raise TypeError(f"expected a string, found {type(value).__name__}")
    return value


def _is_unchanged_since_publish(
    path: Path, segments: tuple[str, ...], published: Mapping[tuple[str, ...], MirrorPublish]
) -> bool:
    """Whether the batched marker for ``segments`` already accounts for the file as it
    sits on disk now - the pre-filter every scanned record starts with, costing one
    stat and no git call at all.

    Only ever skips work: a marker recorded for this exact mtime says git holds what
    the file holds, whoever wrote it and however stale this snapshot is. Every other
    answer falls through to the authoritative check under the record's own lock,
    which is where a decision to write anything has to be made.
    """
    recorded = published.get(segments)
    if recorded is None:
        return False
    try:
        return recorded.mtime_ns == path.stat().st_mtime_ns
    except OSError:
        # Listed before this ran, and a concurrent write or delete reached it in
        # between - on Windows a delete-pending file fails the stat with
        # PermissionError rather than FileNotFoundError. Deciding which it was
        # belongs to the locked path below, which reports absence properly and
        # lets a genuine permission problem raise from the read itself.
        return False


def _migrate_network_file(
    root: Path, path: Path, published: Mapping[tuple[str, ...], MirrorPublish], reads: CachedReads
) -> bool:
    """Import ``path`` if git's version of this key is stale, and report whether it
    changed anything.

    The key comes from the document alone, read the same cheap way a listing does -
    with no series joined and no model built. A key git already holds a ref for costs
    one more cheap check - the mirror's current mtime against the one recorded the
    last time this warehouse published to it (`is_mirror_unchanged_since_publish`) -
    rather than a full load: only a record that has genuinely changed since pays for
    the document (and its parquet).

    A change to a record git already holds is not discarded and does not silently
    win over git's version either: it is committed as a new version off git's
    current tip, the newest edit standing as `update()` would leave it. A record
    naming an import other than the one git's first commit names was deleted and
    imported again under NON_VERSIONED: it starts a new history, and the old
    network's version refs go as a delete would remove them, so a replay of that
    import finds its own version first.

    Held under the record's own lock for the whole of this, the same lock
    `_json_mirror` holds across a live write's ref move and mirror publish: without
    it, this could read a stale tip or a stale mtime a live writer has already moved
    past, and either race that writer's own ref-guard into a spurious failure or,
    worse, succeed and commit that writer's own content again as a phantom version.
    """
    if _is_unchanged_since_publish(path, parse_network_segments(path), published):
        return False

    with record_lock(path):
        if not path.exists():
            # Listed before this lock was taken; a concurrent delete can remove
            # it in between, leaving nothing here to import.
            return False
        payload = StoredNetwork.payload_in(path)
        try:
            document = payload["network"]
            # Checked, not trusted: NetworkKey is a NamedTuple and validates nothing,
            # so without this a name holding a container reaches the encoder and dies
            # inside it - iterating a number raises TypeError, but hashing a list
            # raises AttributeError, which no caller of this should have to know.
            key = NetworkKey(
                project=_validate_string(document["project_name"]),
                name=_validate_string(document["name"]),
            )
            project, name = encode_project_segment(key.project), encode_segment(key.name)
        except (KeyError, TypeError) as unreadable:
            raise CorruptRecordError(path) from unreadable
        current_ref = f"{REF_ROOT}/networks/{project}/{name}/current"
        mirror_ref = build_network_mirror_ref(project, name)
        mtime_ns = path.stat().st_mtime_ns
        current_sha = find_ref_sha(root, current_ref)
        if current_sha is not None and is_mirror_unchanged_since_publish(
            root, mirror_ref, mtime_ns
        ):
            logger.debug("network %r (project %r) is already imported", key.name, key.project)
            return False

        stored = StoredNetwork.load(path, DuckdbLimits.build_default(root))
        import_id = payload.get(AUTHORING_IMPORT_KEY)
        run_values_name = find_run_values_name(payload)
        run_values = (
            build_run_values_path(path, run_values_name) if run_values_name is not None else None
        )
        if run_values is not None and not run_values.is_file():
            run_values = None
        authoring_step = parse_authoring_step(payload, path)
        replaced = (
            _list_refs_a_recreated_network_replaces(root, project, name)
            if current_sha is not None and _is_recreated(root, current_sha, import_id)
            else None
        )
        if (
            current_sha is not None
            and replaced is None
            and _is_network_at_git_tip(reads, name, current_sha, stored.network)
        ):
            # record_mirror_publish is its own ref transaction, separate from the
            # write that just landed - if only that one failed, the content
            # already matches git's tip. Refresh the marker rather than
            # committing a duplicate of what git already holds.
            record_mirror_publish(root, mirror_ref, mtime_ns, current_sha)
            logger.debug(
                "network %r (project %r) publish marker refreshed, not re-imported",
                key.name,
                key.project,
            )
            return False

        if current_sha is None or replaced is not None:
            commit_sha = _commit_network(
                root,
                name,
                stored.network,
                parent_sha=None,
                title="",
                version_number=_MIGRATED_VERSION_NUMBER,
                author_date=stored.created_at,
                authoring_import_id=import_id,
                run_values=run_values,
                authoring_step=authoring_step,
            )
            logger.info("imported network %r (project %r)", key.name, key.project)
        else:
            version_number = read_commit_metadata(root, current_sha).version_number + 1
            commit_sha = _commit_network(
                root,
                name,
                stored.network,
                parent_sha=current_sha,
                title=_RECONCILED_TITLE,
                version_number=version_number,
                run_values=run_values,
            )
            logger.info(
                "imported an update made outside git to network %r (project %r) as version %d",
                key.name,
                key.project,
                version_number,
            )
        version_ref = f"{REF_ROOT}/networks/{project}/{name}/versions/{commit_sha}"
        update_refs(
            root,
            [
                RefUpdate(version_ref, commit_sha, UNBORN),
                RefUpdate(current_ref, commit_sha, current_sha or UNBORN),
                *(replaced or []),
            ],
        )
        record_mirror_publish(root, mirror_ref, mtime_ns, commit_sha)
        return True


def _is_recreated(root: Path, current_sha: str, import_id: str | None) -> bool:
    """A record with no import id is never found re-created: nothing tells it apart
    from an edit."""
    if import_id is None:
        return False
    first = read_commit_metadata(root, _read_root_commit(root, current_sha))
    return first.authoring_import_id != import_id


def _list_refs_a_recreated_network_replaces(
    root: Path, project_segment: str, name_segment: str
) -> list[RefUpdate]:
    """The deletes `GitJsonNetworkWarehouse.delete` makes, bar ``current`` and the
    mirror marker, which the new history's own updates replace."""
    versions = list_refs(root, f"{REF_ROOT}/networks/{project_segment}/{name_segment}/versions/")
    shas = {sha for _, sha in versions}
    attempts = [(ref, sha) for ref, sha in list_refs(root, ATTEMPT_REFS_PREFIX) if sha in shas]
    added = list_run_values_refs_naming(
        list_refs(root, RUN_VALUES_REFS_PREFIX, RUN_VALUES_BY_LABEL_REFS_PREFIX), shas
    )
    figures = list_figures_refs_naming(list_refs(root, FIGURES_REFS_PREFIX), shas)
    answers = list_query_answers_refs_naming(list_refs(root, QUERY_ANSWERS_REFS_PREFIX), shas)
    aggregates = list_aggregates_refs_naming(list_refs(root, AGGREGATES_REFS_PREFIX), shas)
    return [
        RefUpdate(ref, UNBORN, sha)
        for ref, sha in [*versions, *attempts, *added, *figures, *answers, *aggregates]
    ]


def _is_network_at_git_tip(
    reads: CachedReads, name_segment: str, commit_sha: str, network: NetworkModel
) -> bool:
    """Whether ``network`` (freshly loaded from the mirror) is exactly what git's
    current tip already holds - true only when a marker update failed on an
    otherwise-successful write, never a real edit made outside git.
    """
    at_tip = load_network_from_commit(
        reads, name_segment, commit_sha, DuckdbLimits.build_default(reads.root)
    )
    # Hashed rather than compared with ==, which ignores the status and metadata.
    return at_tip.hash_content() == network.hash_content()


def _commit_network(
    root: Path,
    name_segment: str,
    network: NetworkModel,
    *,
    parent_sha: str | None,
    title: str,
    version_number: int,
    author_date: datetime | None = None,
    authoring_import_id: str | None = None,
    run_values: Path | None = None,
    authoring_step: AuthoringStep | None = None,
) -> str:
    """A fresh import (``parent_sha=None``) carries fixed, empty title/description:
    the pre-migration JSON file stores neither, so there is nothing to recover. A
    reconciled update (``parent_sha`` set) carries `_RECONCILED_TITLE` instead, and
    no pinned `author_date` - it is dated now, when the reconciliation happened, not
    whenever the file on disk was last touched.
    """
    version_to_write = build_version_to_write(
        network.serialize_with_series_lengths(),
        series_values=dict(network.iterate_series_values()),
    )
    with tempfile.TemporaryDirectory() as scratch:
        tree_sha = write_network_tree(
            root,
            name_segment,
            version_to_write,
            StoredSeries(Path(scratch) / SERIES_DIRECTORY, DuckdbLimits.build_default(root)),
            run_values=run_values,
        )
    return _commit_tree(
        root,
        tree_sha,
        parent_sha,
        title,
        "",
        version_number,
        author_date=author_date,
        status=network.status.value,
        authoring_import_id=authoring_import_id,
        authoring_step=authoring_step,
    )


def _migrate_project_file(
    root: Path, path: Path, published: Mapping[tuple[str, ...], MirrorPublish]
) -> bool:
    """See `_migrate_network_file` - same shape, same pre-filter, and the same reason
    to hold the record lock for the whole of the rest of it."""
    if _is_unchanged_since_publish(path, (parse_project_segment(path),), published):
        return False

    with record_lock(path):
        if not path.exists():
            return False
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "project" in raw:
                stored = StoredProject.model_validate(raw)
            else:
                stamped = datetime.fromtimestamp(path.stat().st_mtime, tz=UTC)
                stored = StoredProject(
                    project=ProjectModel.model_validate(raw),
                    created_at=stamped,
                    updated_at=stamped,
                )
        except (ValidationError, ValueError, KeyError, TypeError, OSError) as unreadable:
            raise CorruptRecordError(path) from unreadable
        project = stored.project
        segment = encode_project_segment(project.name)
        ref = f"{REF_ROOT}/projects/{segment}/current"
        mirror_ref = build_project_mirror_ref(segment)
        mtime_ns = path.stat().st_mtime_ns
        current_sha = find_ref_sha(root, ref)
        if current_sha is not None and is_mirror_unchanged_since_publish(
            root, mirror_ref, mtime_ns
        ):
            logger.debug("project %r is already imported", project.name)
            return False

        if current_sha is not None and _is_project_at_git_tip(root, segment, current_sha, stored):
            # See _migrate_network_file: only the marker publish failed on an
            # otherwise-successful write. Refresh it rather than committing a
            # duplicate of what git already holds.
            record_mirror_publish(root, mirror_ref, mtime_ns, current_sha)
            logger.debug("project %r publish marker refreshed, not re-imported", project.name)
            return False

        if current_sha is None:
            commit_sha = _commit_project(
                root,
                segment,
                project,
                parent_sha=None,
                title=_GENERIC_PROJECT_TITLE,
                version_number=_MIGRATED_VERSION_NUMBER,
                author_date=stored.created_at,
            )
            if _whole_second(stored.updated_at) != _whole_second(stored.created_at):
                commit_sha = _commit_project(
                    root,
                    segment,
                    project,
                    parent_sha=commit_sha,
                    title=_GENERIC_PROJECT_TITLE,
                    version_number=_MIGRATED_VERSION_NUMBER + 1,
                    author_date=stored.updated_at,
                )
            logger.info("imported project %r", project.name)
        else:
            version_number = read_commit_metadata(root, current_sha).version_number + 1
            commit_sha = _commit_project(
                root,
                segment,
                project,
                parent_sha=current_sha,
                title=_RECONCILED_TITLE,
                version_number=version_number,
                author_date=stored.updated_at,
            )
            logger.info(
                "imported an update made outside git to project %r as version %d",
                project.name,
                version_number,
            )
        # ProjectWarehouse.update is deliberately unguarded on both adapters, so this
        # carries no expected value for either branch - see git_json_project_warehouse.
        update_refs(root, [RefUpdate(ref, commit_sha)])
        record_mirror_publish(root, mirror_ref, mtime_ns, commit_sha)
        return True


def _is_project_at_git_tip(
    root: Path, segment: str, commit_sha: str, stored: StoredProject
) -> bool:
    """See `_is_network_at_git_tip`. The tip's author date is the project's ``updated_at``,
    so a stamp the tip does not hold is an edit too."""
    content = read_blob_at_path(root, commit_sha, f"{segment}.json")
    committed_at = read_commit_metadata(root, commit_sha).created_at
    is_same_project = ProjectModel.model_validate_json(content) == stored.project
    return is_same_project and _whole_second(committed_at) == _whole_second(stored.updated_at)


def _commit_project(
    root: Path,
    segment: str,
    project: ProjectModel,
    *,
    parent_sha: str | None,
    title: str,
    version_number: int,
    author_date: datetime | None = None,
) -> str:
    content = project.model_dump_json(indent=2) + "\n"
    tree_sha = write_tree(root, {f"{segment}.json": write_object(root, content.encode())})
    return _commit_tree(
        root, tree_sha, parent_sha, title, "", version_number, author_date=author_date
    )


def _parse_ref_sha(line: str) -> tuple[str, str]:
    ref, sha = line.split(" ", 1)
    return ref, sha
