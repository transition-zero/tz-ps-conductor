"""Filesystem-path helpers shared by the JSON warehouse adapters.

Names become filenames through a lossy slug, so a filename cannot be turned
back into a name — ``list()`` reads names out of each file's body instead.
The digest appended to every slug makes a collision between two names
collision-resistant rather than impossible, and it is also why no name needs
refusing: nothing is reserved, too long, or illegal once a segment always
ends in "-" followed by hex.
"""

from __future__ import annotations

import hashlib
import logging
import os
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from shutil import rmtree
from uuid import uuid4

from filelock import FileLock
from tz_ps_models import ProjectModel

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._project_name import get_project_name
from tz_ps_datawarehouse.errors import StorageUnwritableError

logger = logging.getLogger(__name__)

_SLUG_CHARACTERS = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-_")
"""Kept as-is in a slug; every other character becomes an underscore.

No "." — Win32 resolves a device name from the text before the FIRST dot, so a
slug free of dots is what keeps "con.baseline" from opening the console.
"""

_HASH_LENGTH = 12
"""Hex characters of the name digest. 48 bits: collision-resistant, not
injective. ``create``/``_create_the_first_version`` check the path first, so a colliding create
raises AlreadyExists; ``update``/``get``/``delete`` do not, and would silently
act on the other colliding name.
"""

_NAME_MAXIMUM_LENGTH = 255
"""ext4, APFS and NTFS alike cap a single path component here."""

_LONGEST_SUFFIX = ".json.lock"
"""A budget as though the slug named a record file with its longest sidecar —
deliberately conservative, since the same encoder also names git ref segments."""

_MAXIMUM_SLUG_LENGTH = _NAME_MAXIMUM_LENGTH - len(_LONGEST_SUFFIX) - _HASH_LENGTH - 1

_locks_guard = threading.Lock()
_write_locks: dict[Path, threading.RLock] = {}
_file_locks: dict[Path, FileLock] = {}

_REPLACE_RETRY_SECONDS = 5.0
"""How long a rename refused by Windows is waited out. The same window
`sqlite._engine` gives the jobs database for the same class of refusal.
"""

_REPLACE_POLL_SECONDS = 0.05
"""How often a rename refused by Windows is retried inside that window."""

_IS_WINDOWS = sys.platform == "win32"
"""Only Windows refuses a rename while a handle is open on either file. Everywhere else
a refused rename is a permanent permission problem, and waiting it out would hold the
record lock against every other reader and writer of that record.
"""

PROJECTS_DIRECTORY = "projects"
NETWORKS_DIRECTORY = "networks"
WORKFLOWS_DIRECTORY = "workflows"
SERIES_DIRECTORY = "series"
PROJECT_FILE = "project.json"
NETWORK_FILE = "network.json"
DASHBOARDS_FILE = "dashboards.json"
WORKFLOW_FILE = "workflow.json"
WORKFLOW_CODE_FILE = "workflow.py"
"""The current version's module, beside the document, so a person reading the directory
finds the workflow's code as Python and ``git log -p`` shows a line diff of it."""

WORKFLOW_CODE_DIRECTORY = "code"

PROJECT_ALIASES_FILE = "_aliases.json"
RENAMES_DIRECTORY = "_renames"
NETWORK_ALIASES_FILE = "_network_aliases.json"
NETWORK_RENAMES_DIRECTORY = "_network_renames"
"""These sit among the project directories but outside the encoder's range, and hold no
``project.json``, so no project collides with them and no listing reads them."""


def build_project_aliases_path(root: Path) -> Path:
    return root / PROJECTS_DIRECTORY / PROJECT_ALIASES_FILE


def build_rename_intent_path(root: Path, old: str) -> Path:
    return root / PROJECTS_DIRECTORY / RENAMES_DIRECTORY / f"{encode_project_segment(old)}.json"


def list_rename_intent_paths(root: Path) -> list[Path]:
    directory = root / PROJECTS_DIRECTORY / RENAMES_DIRECTORY
    return sorted(directory.glob("*.json")) if directory.is_dir() else []


def build_network_aliases_path(root: Path) -> Path:
    return root / PROJECTS_DIRECTORY / NETWORK_ALIASES_FILE


def build_network_rename_intent_path(root: Path, project: str, old: str) -> Path:
    return (
        root
        / PROJECTS_DIRECTORY
        / NETWORK_RENAMES_DIRECTORY
        / encode_project_segment(project)
        / f"{encode_segment(old)}.json"
    )


def list_network_rename_intent_paths(root: Path) -> list[Path]:
    directory = root / PROJECTS_DIRECTORY / NETWORK_RENAMES_DIRECTORY
    return sorted(directory.glob("*/*.json")) if directory.is_dir() else []


def build_project_directory(root: Path, name: str | ProjectModel) -> Path:
    return root / PROJECTS_DIRECTORY / encode_project_segment(get_project_name(name))


def build_project_record_path(root: Path, name: str | ProjectModel) -> Path:
    return build_project_directory(root, name) / PROJECT_FILE


def build_network_directory(root: Path, project: str, name: str) -> Path:
    return build_project_directory(root, project) / NETWORKS_DIRECTORY / encode_segment(name)


def build_network_record_path(root: Path, project: str, name: str) -> Path:
    return build_network_directory(root, project, name) / NETWORK_FILE


def build_dashboards_path(record: Path) -> Path:
    """Where a network's dashboards sit: one file beside its record, which names it no
    more than it names its lock file, so every move and delete of the record sees to it."""
    return record.parent / DASHBOARDS_FILE


def rename_dashboards_if_present(old_record: Path, new_record: Path) -> None:
    """Call before the record itself moves, holding its lock. Safe to repeat: a move
    already made finds no file to move. Dashboards already under the new name are the ones
    kept, because a repeated move would otherwise put a later file over them."""
    held = build_dashboards_path(old_record)
    if not held.is_file():
        return
    moved = build_dashboards_path(new_record)
    if moved.exists():
        held.unlink()
        return
    new_record.parent.mkdir(parents=True, exist_ok=True)
    os.replace(held, moved)


def discard_dashboards(record: Path) -> None:
    """Call holding the record's lock."""
    build_dashboards_path(record).unlink(missing_ok=True)


def discard_orphaned_dashboards(root: Path, project: str) -> None:
    """Call under the project's lock, before a rename starts moving networks into it.
    Dashboards with no record beside them are what a stopped delete left, and a move
    keeps what it finds at its destination."""
    networks = build_project_directory(root, project) / NETWORKS_DIRECTORY
    for held in networks.glob(f"*/{DASHBOARDS_FILE}"):
        if not (held.parent / NETWORK_FILE).exists():
            held.unlink()


def holds_dashboards_alone(record: Path) -> bool:
    """Whether a network's directory holds its dashboards and no record. GIT writes no
    publish marker beside one: its next start reads a marker with a directory and no
    record as a delete made where NON_VERSIONED reads, and deletes the network."""
    return not record.exists() and build_dashboards_path(record).is_file()


def build_workflow_directory(root: Path, project: str, name: str) -> Path:
    return build_project_directory(root, project) / WORKFLOWS_DIRECTORY / encode_segment(name)


def build_workflow_record_path(root: Path, project: str, name: str) -> Path:
    return build_workflow_directory(root, project, name) / WORKFLOW_FILE


def build_workflow_code_path(root: Path, project: str, name: str) -> Path:
    """The current version's module. See ``WORKFLOW_CODE_FILE``."""
    return build_workflow_directory(root, project, name) / WORKFLOW_CODE_FILE


def build_workflow_code_directory(root: Path, project: str, name: str) -> Path:
    """Where each version's module sits. See ``build_workflow_version_code_path``."""
    return build_workflow_directory(root, project, name) / WORKFLOW_CODE_DIRECTORY


def build_workflow_version_code_path(root: Path, project: str, name: str, code_hash: str) -> Path:
    """One version's module, named by the hash of its own text, so two versions holding
    equal text name one file and a restore writes none."""
    return build_workflow_code_directory(root, project, name) / f"{code_hash}.py"


def build_workflow_code_entry_name(code_hash: str) -> str:
    """The same version module's name inside a git tree, which takes a path holding a
    slash."""
    return f"{WORKFLOW_CODE_DIRECTORY}/{code_hash}.py"


def list_workflow_record_paths(root: Path, project: str | None = None) -> list[Path]:
    """Every stored workflow's record.

    The unfiltered form globs the project directories rather than reading the project
    records: a project whose own ``project.json`` is absent still holds its workflows
    here. The caller orders the records it parses by their own key, because these paths
    carry the encoded, lower-cased segments.
    """
    if project is not None:
        directories = [build_project_directory(root, project)]
    else:
        directories = sorted((root / PROJECTS_DIRECTORY).glob("*"))
    return [
        record
        for directory in directories
        for record in sorted((directory / WORKFLOWS_DIRECTORY).glob(f"*/{WORKFLOW_FILE}"))
    ]


def parse_workflow_segments(record: Path) -> tuple[str, str]:
    """The project segment and the name segment out of a stored workflow's record path,
    in the encoded form a git ref carries, so a caller with the path alone needs no
    document."""
    directory = record.parent
    return directory.parent.parent.name, directory.name


def build_project_directory_from_segment(root: Path, segment: str) -> Path:
    """A project's directory from a segment already encoded - the form a git ref
    carries, which ``build_project_directory`` would encode a second time."""
    return root / PROJECTS_DIRECTORY / segment


def build_project_record_path_from_segment(root: Path, segment: str) -> Path:
    """See ``build_project_directory_from_segment``."""
    return build_project_directory_from_segment(root, segment) / PROJECT_FILE


def build_network_directory_from_segments(root: Path, project: str, name: str) -> Path:
    """See ``build_project_directory_from_segment``: both segments are already encoded."""
    return build_project_directory_from_segment(root, project) / NETWORKS_DIRECTORY / name


def build_network_record_path_from_segments(root: Path, project: str, name: str) -> Path:
    """See ``build_project_directory_from_segment``: both segments are already encoded."""
    return build_network_directory_from_segments(root, project, name) / NETWORK_FILE


def parse_network_segments(record: Path) -> tuple[str, str]:
    """The (project, name) segments ``record`` sits under, as
    ``build_network_record_path_from_segments`` laid them out. The encoding is one-way, so
    a caller wanting the names themselves reads them out of the document."""
    return record.parent.parent.parent.name, record.parent.name


def parse_project_segment(record: Path) -> str:
    """See ``parse_network_segments``."""
    return record.parent.name


def list_project_record_paths(root: Path) -> list[Path]:
    directory = root / PROJECTS_DIRECTORY
    if not directory.is_dir():
        return []
    # The document, not the directory: deleting a record leaves the directory behind,
    # and a listing that walked directories would still report it.
    return sorted(
        record
        for project_directory in directory.iterdir()
        if project_directory.is_dir() and (record := project_directory / PROJECT_FILE).is_file()
    )


def list_network_record_paths(root: Path, project: str | None = None) -> list[Path]:
    if project is not None:
        holders = [build_project_directory(root, project) / NETWORKS_DIRECTORY]
    else:
        projects = root / PROJECTS_DIRECTORY
        holders = (
            [
                project_directory / NETWORKS_DIRECTORY
                for project_directory in projects.iterdir()
                if project_directory.is_dir()
            ]
            if projects.is_dir()
            else []
        )
    return sorted(
        record
        for holder in holders
        if holder.is_dir()
        for network_directory in holder.iterdir()
        if network_directory.is_dir() and (record := network_directory / NETWORK_FILE).is_file()
    )


class MalformedSeriesNameError(ValueError):
    """A stored document names a series directory that is not one path component."""


def build_series_directory(record: Path, name: str = SERIES_DIRECTORY) -> Path:
    """Where a record's long series sit: a directory beside the document itself.

    The document names the directory, so a save writes a fresh one and the document
    that names it is the only step that publishes it. One path component, so a name a
    tampered document carries cannot reach outside the record's own directory.
    """
    if name in ("", ".", "..") or name != Path(name).name:
        raise MalformedSeriesNameError(f"{name!r} does not name a series directory")
    return record.parent / name


def build_fresh_series_name() -> str:
    """A name no previous save used, so a failed save leaves the previous partitions
    where the previous document still names them."""
    return f"{SERIES_DIRECTORY}-{uuid4().hex}"


def list_series_directories(record: Path) -> list[Path]:
    """Every partition directory beside ``record``, named or not."""
    return sorted(
        directory for directory in record.parent.glob(f"{SERIES_DIRECTORY}*") if directory.is_dir()
    )


def discard_series_except(record: Path, keep: str | None) -> None:
    """Every partition directory beside ``record`` that its document no longer names.

    Called only once the document naming ``keep`` is on disk, so nothing any readable
    document names is ever removed.
    """
    for directory in list_series_directories(record):
        if directory.name != keep:
            rmtree(directory, ignore_errors=True)


AGGREGATES_SUFFIX = "-aggregates.parquet"


def build_aggregates_path(record: Path, series_name: str) -> Path:
    """Where a record's stored aggregates sit: one file named after the partitions
    directory it answers for, so a save that writes a fresh directory writes a fresh file
    and the two cannot disagree (#2801, decision 32)."""
    return build_series_directory(record, series_name).with_name(
        f"{series_name}{AGGREGATES_SUFFIX}"
    )


def discard_aggregates_except(record: Path, keep: str | None) -> None:
    """Every stored aggregates file beside ``record`` that its document no longer names,
    as ``discard_series_except`` removes the partitions."""
    kept = None if keep is None else f"{keep}{AGGREGATES_SUFFIX}"
    for held in record.parent.glob(f"{SERIES_DIRECTORY}*{AGGREGATES_SUFFIX}"):
        if held.name != kept:
            held.unlink(missing_ok=True)


RUN_VALUES_PREFIX = "run_values"

_RUN_VALUES_SUFFIX = ".parquet"


def build_run_values_path(record: Path, name: str) -> Path:
    """Where a record's run values sit: a file beside the document, named by it, as the
    series directory is."""
    if name in ("", ".", "..") or name != Path(name).name:
        raise MalformedSeriesNameError(f"{name!r} does not name a run values file")
    return record.parent / name


def build_fresh_run_values_name() -> str:
    return f"{RUN_VALUES_PREFIX}-{uuid4().hex}{_RUN_VALUES_SUFFIX}"


def discard_run_values_except(record: Path, keep: str | None) -> None:
    """Every run values file beside ``record`` that its document no longer names. Called
    only once the document naming ``keep`` is on disk."""
    for held in record.parent.glob(f"{RUN_VALUES_PREFIX}*{_RUN_VALUES_SUFFIX}"):
        if held.name != keep:
            held.unlink(missing_ok=True)


_LOCK_SUFFIX = ".lock"
"""Appended to a record's path for its lock file. Distinct from ".tmp", which
atomic_write already claims for the same path."""

_UNASSIGNED_PROJECT_SEGMENT = "_unassigned"
"""The on-disk segment for the "" (unassigned) project.

Unreachable by the encoder, which always ends a segment with "-" followed by
_HASH_LENGTH hex characters.
"""


def encode_segment(name: str) -> str:
    """``name`` as one path segment: a readable lowercase slug, plus a digest
    of the exact name so two names sharing a slug are collision-resistant
    against sharing a file, though not immune to it.

    One-way. The digest is also why the segment can never be "." or "..", end
    in a dot or space, or match a Windows device name.
    """
    slug = "".join(_slug_character(character) for character in name)
    return f"{slug[:_MAXIMUM_SLUG_LENGTH]}-{_digest(name)}"


def _slug_character(character: str) -> str:
    lowered = character.lower()
    return lowered if lowered in _SLUG_CHARACTERS else "_"


def _digest(name: str) -> str:
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:_HASH_LENGTH]


def encode_project_segment(name: str) -> str:
    """The on-disk path segment for a project name.

    "" is the reserved "unassigned" project, which has no slug of its own, so
    a fixed unreachable segment stands in for it.
    """
    if name == "":
        return _UNASSIGNED_PROJECT_SEGMENT
    return encode_segment(name)


def _normalise_lock_path(path: Path) -> Path:
    """The one spelling both locks on ``path`` are keyed by, so two string or relative
    spellings of the same file share them.

    Resolved through its folder, made first, never through the record itself: on
    Windows ``Path.resolve`` keeps the ``\\\\?\\`` prefix on a missing file whose folder
    appears during the call, so a record resolved as another thread first locks it gets
    two spellings, two locks of each kind, and a nested hold that deadlocks.
    """
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as refused:
        raise_logged(logger, StorageUnwritableError(path), refused)
    return path.parent.resolve() / path.name


def _build_shared_lock(resolved: Path) -> threading.RLock:
    """The in-process lock guarding ``resolved``, creating one on first use.

    An RLock, not a Lock: ``record_lock`` holds it across a read and the
    ``write_atomically`` that follows, and that write takes it again.
    """
    with _locks_guard:
        lock = _write_locks.get(resolved)
        if lock is None:
            lock = threading.RLock()
            _write_locks[resolved] = lock
        return lock


def _build_lock_path(path: Path) -> Path:
    return path.with_name(path.name + _LOCK_SUFFIX)


def _build_shared_file_lock(resolved: Path) -> FileLock:
    """The cross-process lock guarding ``resolved``, creating one on first use.

    Cached per resolved path because filelock counts nested acquisitions on the
    instance: a fresh one inside ``record_lock`` would block on the outer hold.
    """
    with _locks_guard:
        lock = _file_locks.get(resolved)
        if lock is None:
            lock = FileLock(str(_build_lock_path(resolved)))
            _file_locks[resolved] = lock
        return lock


@contextmanager
def _hold_file_lock(resolved: Path) -> Iterator[None]:
    """filelock opens the lock file O_RDWR|O_TRUNC|O_CREAT, so a directory the process
    cannot write refuses the acquire rather than the read it guards.

    Only the acquire is guarded: an OSError out of the caller's body is the read's own
    failure, not the storage refusing a write.
    """
    lock = _build_shared_file_lock(resolved)
    try:
        lock.acquire()
    except OSError as refused:
        raise_logged(logger, StorageUnwritableError(resolved), refused)
    try:
        yield
    finally:
        lock.release()


@contextmanager
def _hold_both_locks(path: Path) -> Iterator[None]:
    """Both locks, in this order. filelock is thread-local by default and an OS file
    lock is held per process, so two threads of one process would each take it and
    neither would exclude the other; the in-process lock outside is what settles them.
    """
    resolved = _normalise_lock_path(path)
    with _build_shared_lock(resolved), _hold_file_lock(resolved):
        yield


@contextmanager
def record_lock(path: Path) -> Iterator[None]:
    """Hold ``path`` across a read and the write derived from it.

    A read-modify-write is last-write-wins without this, however each half is
    guarded on its own: two writers read the same version and one write is lost.

    A plain read takes it too, including the ``exists`` check that precedes one.
    ``write_atomically`` renames over the record, and on Windows an open of a
    delete-pending file fails while ``Path.exists`` answers False, so a read
    that does not exclude the rename fails or reports the record as absent.

    Taking the lock creates the lock file and its parent directory, so a read needs
    write access to the record's directory. A lookup of a record that was never
    stored takes no lock at all - see ``record_lock_if_present``.
    """
    with _hold_both_locks(path):
        logger.debug("acquired record lock for %s", path)
        yield


@contextmanager
def record_lock_if_present(path: Path) -> Iterator[bool]:
    """Whether ``path`` holds a record, with ``record_lock`` held for the caller's body
    when it does.

    Neither the record nor its lock file means absent, and nothing is taken: a writer
    creates the lock file before it renames over the record, so there is nothing for a
    lock to exclude. Taking it would create the lock file, its parent directory and a
    permanent cache entry for a name nobody ever stored.
    """
    if not path.exists() and not _build_lock_path(path).exists():
        yield False
        return
    with record_lock(path):
        yield path.exists()


def write_atomically(path: Path, text: str) -> None:
    """Write ``text`` to ``path`` atomically: a sibling temp file, then a rename.

    Guards against a crash mid-write leaving a truncated/corrupt JSON file
    behind - `Path.replace` is an atomic rename on POSIX and Windows.

    Serialized against every other writer of the same path, in this process and
    in any other over the same root; writes to different paths proceed
    independently. A caller deriving the text from a read holds ``record_lock``
    over both instead, since the guard here starts too late for that.
    """
    with _hold_both_locks(path):
        logger.debug("acquired write lock for %s", path)
        write_atomically_under_a_held_lock(path, text)


def write_atomically_under_a_held_lock(path: Path, text: str) -> None:
    """``write_atomically`` with no lock of its own, for a file whose writer already holds
    the lock of the record that names it.

    It takes none, so it leaves no lock file beside a file a person reads and caches no
    lock for a name that is written once. A caller that holds no record lock calls
    ``write_atomically`` instead.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_name(path.name + ".tmp")
    # newline="\n" or Windows would store CRLF, making the same warehouse
    # byte-different across platforms.
    temporary_path.write_text(text, encoding="utf-8", newline="\n")
    _replace_with_retries(temporary_path, path)
    logger.debug("wrote %s (%d bytes)", path, len(text.encode("utf-8")))


def _replace_with_retries(temporary_path: Path, path: Path) -> None:
    """Windows refuses a rename while any handle is open on either file, and a virus
    scanner opens a file it has just seen written, so a rename can be refused for a
    moment with no other writer of ours involved. The record lock cannot exclude a
    process outside the application, so the refusal is waited out instead. A refusal
    that outlasts the deadline is raised, as a real permission problem must be.
    """
    deadline = time.monotonic() + _REPLACE_RETRY_SECONDS
    while True:
        try:
            temporary_path.replace(path)
            return
        except PermissionError:
            if not _is_worth_waiting_out(temporary_path, deadline):
                raise
            time.sleep(_REPLACE_POLL_SECONDS)


def _is_worth_waiting_out(temporary_path: Path, deadline: float) -> bool:
    """False for a refusal that will not clear on its own.

    The refusal that outlasted the window says so at WARNING, which is what tells an
    operator a real permission problem from a scanner holding the file for a moment.
    """
    if not _IS_WINDOWS:
        return False
    if time.monotonic() >= deadline:
        logger.warning("rename of %s was refused for the whole retry window", temporary_path)
        return False
    logger.debug("rename of %s was refused; waiting", temporary_path)
    return True
