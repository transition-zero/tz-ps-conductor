"""Low-level git plumbing shared by the git-backed warehouse adapters.

Uses git plumbing commands (hash-object, mktree, commit-tree, update-ref,
for-each-ref, rev-parse, cat-file) against the object store and refs
directly - never a working tree or content-mutating porcelain commands
like `git commit`/`git checkout`.

Two narrow exceptions read/write repository setup rather than content:
 -`git init` (ensure_repo, to create the repository)
 - `git config --get` (_config_value, to read committer identity).

Every function takes the warehouse root as `root`/`cwd`;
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
import shutil
import subprocess
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import NamedTuple

from tz_ps_models import NetworkModel, ProjectModel

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import (
    encode_segment,
    network_records,
    project_records,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    SeriesDataset,
    SplitDocument,
    holds_a_partition,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.adapters.outbound.stored_network import StoredNetwork
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError

logger = logging.getLogger(__name__)

REF_ROOT = "refs/tz-ps-warehouse"


def ref_migrated() -> str:
    return f"{REF_ROOT}/meta/migrated"


_VERSION_NUMBER_TRAILER = "Version-Number"
_AUTHORING_RUN_TRAILER = "Authoring-Run"
"""Absent on a version a person saved, which is what None means."""

_AUTHORING_ATTEMPT_TRAILER = "Authoring-Attempt"
"""Which attempt at that run wrote it. Part of the commit's identity, so two attempts
that fail the same way in the same second are still two versions rather than one sha."""

_STATUS_TRAILER = "Status"

_WRITTEN_AT_TRAILER = "Written-At"

_DEFAULT_STATUS = "not_run"
"""What a commit written before the status trailer existed reports."""

_MIGRATED_VERSION_NUMBER = 1
_GENERIC_PROJECT_TITLE = "Imported from existing warehouse"


def assert_git_installed() -> None:
    """Raise GitNotInstalledError if the `git` binary isn't on PATH."""
    if shutil.which("git") is None:
        log_and_raise(logger, GitNotInstalledError())
    logger.debug("git binary found")


def ensure_repo(root: Path) -> bool:
    """Ensure `root` is a git repository, initializing it if needed.

    Returns True if `root` was newly initialized (no prior `.git`), False
    if it was already a git repository. Checked directly via `.git`
    rather than `git rev-parse --git-dir`, which would otherwise walk up
    to an ancestor repository if `root` happens to be nested inside one.

    Also migrates any pre-existing JSON warehouse files into git, if not already
    done - checked on every call, not just when the repository is first created,
    but a no-op past the first once the `refs/tz-ps-warehouse/meta/migrated`
    marker is set. An empty root has the marker set immediately, with nothing to
    import: past that point the JSON files this warehouse's own mirror goes on to
    write are never mistaken for a pre-existing warehouse to import.
    """
    root.mkdir(parents=True, exist_ok=True)

    git_existed = (root / ".git").exists()
    if git_existed:
        logger.debug("%s is already a git repository", root)
    else:
        logger.info("initializing git repository at %s", root)
        _run_git(["init", "--quiet"], cwd=root)

    """A ref nests two encoded segments and a 40-character commit id, which
    passes Windows' 260-character limit on names well short of the length
    the models allow; git enforces that limit itself unless told not to."""
    _run_git(["config", "core.longpaths", "true"], cwd=root)

    _migrate_if_needed(root)

    return not git_existed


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
    )


def list_refs(root: Path, prefix: str) -> list[tuple[str, str]]:
    """(ref, sha) pairs for every ref under `prefix`."""
    output = _run_git(
        ["for-each-ref", "--format=%(refname) %(objectname)", prefix], cwd=root
    ).decode("utf-8")

    return [_split_ref_sha(line) for line in output.splitlines() if line]


def resolve_ref(root: Path, ref: str) -> str | None:
    """The SHA `ref` points at, or None if it doesn't exist - a missing
    ref is a normal outcome, so this bypasses _run_git()'s
    raise-on-nonzero-exit behaviour, like _config_value(). Still logs at
    DEBUG around the subprocess call like every other git invocation in
    this module."""
    args = ["rev-parse", "--verify", "--quiet", ref]
    logger.debug("running git %s (cwd=%s)", " ".join(args), root)
    result = subprocess.run(["git", *args], cwd=root, capture_output=True)
    logger.debug("git %s exited %d", args[0], result.returncode)
    if result.returncode != 0:
        return None
    return result.stdout.decode("utf-8").strip()


class RefUpdate(NamedTuple):
    ref: str
    sha: str
    expected: str = ""
    """The sha the ref must already hold, or UNBORN for one that must not exist."""


def update_refs(root: Path, updates: list[RefUpdate]) -> None:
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
            f"update {each.ref} {each.sha}{'' if not each.expected else f' {each.expected}'}"
            for each in updates
        ],
    )


def delete_refs(root: Path, refs: list[str]) -> None:
    """Delete every ref, or none of them. See update_refs()."""
    _run_ref_transaction(root, [f"delete {ref}" for ref in refs])


def _run_git(
    args: list[str],
    *,
    cwd: Path,
    input_bytes: bytes | None = None,
    env: Mapping[str, str] | None = None,
    on_error_raise: bool = True,
) -> bytes:
    """Run `git <args>` in `cwd`, returning stdout.

    `env`, when given, is merged on top of the current process
    environment (not a full replacement) - used to set
    GIT_AUTHOR_*/GIT_COMMITTER_* for commit_tree() without losing PATH
    and everything else a subprocess needs.
    """
    full_env = {**os.environ, **env} if env is not None else None

    logger.debug("running git %s (cwd=%s)", " ".join(args), cwd)
    result = subprocess.run(
        ["git", *args], cwd=cwd, input=input_bytes, capture_output=True, env=full_env
    )
    if result.returncode != 0 and not on_error_raise:
        logger.debug("git %s exited %d", args[0], result.returncode)
        return b""
    _raise_when_git_failed(args, result.returncode, result.stderr)
    return result.stdout


def run_git_into(args: list[str], *, cwd: Path, destination: Path) -> None:
    """Nothing git writes becomes a Python object, which is what a partition holding a
    year of hourly values needs.
    """
    logger.debug("running git %s into %s (cwd=%s)", " ".join(args), destination, cwd)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as sink:
        result = subprocess.run(["git", *args], cwd=cwd, stdout=sink, stderr=subprocess.PIPE)
    _raise_when_git_failed(args, result.returncode, result.stderr)


def _raise_when_git_failed(args: list[str], returncode: int, stderr: bytes) -> None:
    logger.debug("git %s exited %d", args[0], returncode)
    if returncode != 0:
        message = stderr.decode("utf-8", errors="replace").strip()
        log_and_raise(logger, GitCommandError(args, returncode, message))


def _resolve_commit_identity(root: Path) -> tuple[str, str]:
    """The identity to author/commit as: the machine's configured git
    user.name/user.email if both are set, else a fixed bot identity.

    Never mixes one real value with a fake one - if either is unset, both
    fall back together.
    """
    name = _config_value(root, "user.name")
    email = _config_value(root, "user.email")
    if name and email:
        logger.debug("using configured git identity %s <%s>", name, email)
        return name, email

    logger.debug("falling back to bot commit identity")

    _BOT_NAME = "TZ PS Composer"
    _BOT_EMAIL = "warehouse@transitionzero.org"
    return _BOT_NAME, _BOT_EMAIL


def _config_value(root: Path, key: str) -> str | None:
    """A single git config value, or None if unset - a missing key is a
    normal outcome here, not a failure, so this bypasses _run_git()'s
    raise-on-nonzero-exit behaviour. Still logs at DEBUG around the
    subprocess call like every other git invocation in this module."""
    result = _run_git(["config", "--get", key], cwd=root, on_error_raise=False)
    value = result.decode("utf-8").strip()
    return value or None


def hash_object(root: Path, data: bytes) -> str:
    return _run_git(["hash-object", "-w", "--stdin"], cwd=root, input_bytes=data).decode().strip()


def hash_file(root: Path, path: Path) -> str:
    return _run_git(["hash-object", "-w", "--", str(path)], cwd=root).decode().strip()


def list_paths_under(root: Path, commit_sha: str, directory: str) -> list[str]:
    found = _run_git(
        ["ls-tree", "-r", "--name-only", commit_sha, "--", f"{directory}/"], cwd=root
    ).decode()
    return [line for line in found.splitlines() if line]


SERIES_DIRECTORY = "series"
"""Where a version's parquet partitions sit inside its commit tree."""


def write_network_tree(
    root: Path, name_segment: str, split: SplitDocument, limits: DuckdbLimits
) -> str:
    """A version's document and every partition it names, as one tree.

    Each partition is a blob git reads off a file, so no partition's bytes are ever
    held in this process.
    """
    content = json.dumps(split.document, indent=2) + "\n"
    entries = {f"{name_segment}.json": hash_object(root, content.encode("utf-8"))}
    with tempfile.TemporaryDirectory() as scratch:
        dataset = SeriesDataset(Path(scratch) / SERIES_DIRECTORY, limits)
        dataset.write(split.rows, split.handover)
        entries.update(
            {
                f"{SERIES_DIRECTORY}/{dataset.relative_name_of(file)}": hash_file(root, file)
                for file in dataset.files()
            }
        )
        return write_tree(root, entries)


def write_tree(root: Path, entries: Mapping[str, str]) -> str:
    """The scratch ``GIT_INDEX_FILE`` is what keeps the repository's real index
    untouched."""
    for name in entries:
        if any(character in name for character in ("\n", "\r", "\t")):
            raise ValueError(f"{name!r} is not a valid git tree entry name")
    with tempfile.TemporaryDirectory() as scratch:
        environment = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        for name, blob_sha in sorted(entries.items()):
            _run_git(
                ["update-index", "--add", "--cacheinfo", f"100644,{blob_sha},{name}"],
                cwd=root,
                env=environment,
            )
        return _run_git(["write-tree"], cwd=root, env=environment).decode().strip()


def _build_message(
    title: str,
    description: str,
    version_number: int,
    authoring_run_id: str | None,
    status: str,
    written_at: datetime,
    authoring_attempt_id: str | None = None,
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
) -> str:
    """Create a commit. `author_date`, when given, pins both the author
    and committer timestamp (used by migration to preserve an imported
    version's original created_at instead of stamping "now"); omitted,
    git stamps the current time as usual."""
    name, email = _resolve_commit_identity(root)
    pinned = _as_utc(author_date)
    message = _build_message(
        title,
        description,
        version_number,
        authoring_run_id,
        status,
        pinned or datetime.now(UTC),
        authoring_attempt_id,
    )
    args = ["commit-tree", tree_sha]
    if parent_sha is not None:
        args += ["-p", parent_sha]
    env = {
        "GIT_AUTHOR_NAME": name,
        "GIT_AUTHOR_EMAIL": email,
        "GIT_COMMITTER_NAME": name,
        "GIT_COMMITTER_EMAIL": email,
    }
    if pinned is not None:
        stamp = f"{int(pinned.timestamp())} +0000"
        env["GIT_AUTHOR_DATE"] = stamp
        env["GIT_COMMITTER_DATE"] = stamp
    return _run_git(args, cwd=root, input_bytes=message.encode("utf-8"), env=env).decode().strip()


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


def read_commit_metadata(root: Path, commit_sha: str) -> CommitMetadata:
    raw = _run_git(["cat-file", "-p", commit_sha], cwd=root).decode("utf-8")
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


def _parse_message(message: str) -> _ParsedMessage:
    """Reverse of _build_message()."""
    body_lines, trailers = _split_trailers(message.rstrip("\n").split("\n"))
    version_number = int(trailers[_VERSION_NUMBER_TRAILER])
    authoring_run_id = trailers.get(_AUTHORING_RUN_TRAILER)
    attempt_id = trailers.get(_AUTHORING_ATTEMPT_TRAILER)
    status = trailers.get(_STATUS_TRAILER, _DEFAULT_STATUS)
    written_at = _parse_written_at(trailers.get(_WRITTEN_AT_TRAILER))
    if body_lines and body_lines[-1] == "":
        body_lines = body_lines[:-1]
    if not body_lines:
        return _ParsedMessage(
            "", "", version_number, authoring_run_id, status, written_at, attempt_id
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
    )


def _parse_written_at(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        return _as_utc(datetime.fromisoformat(value))
    except ValueError:
        logger.warning("ignoring unreadable %s trailer %r", _WRITTEN_AT_TRAILER, value)
        return None


def _as_utc(value: datetime | None) -> datetime | None:
    # created_at, which this is sorted beside and falls back to, is always aware, and a
    # stored timestamp can be naive: comparing the two raises.
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def _split_trailers(lines: list[str]) -> tuple[list[str], dict[str, str]]:
    known = (
        _VERSION_NUMBER_TRAILER,
        _AUTHORING_RUN_TRAILER,
        _AUTHORING_ATTEMPT_TRAILER,
        _STATUS_TRAILER,
        _WRITTEN_AT_TRAILER,
    )
    found: dict[str, str] = {}
    body = list(lines)
    while body:
        matched = next((each for each in known if body[-1].startswith(f"{each}: ")), None)
        if matched is None:
            break
        found[matched] = body[-1][len(matched) + 2 :]
        body = body[:-1]
    return body, found


def root_commit_date(root: Path, commit_sha: str) -> datetime:
    """When the first commit reachable from ``commit_sha`` was authored.

    Every version of a network descends from the same first commit, whichever tip is
    current, so this is when the record was created.
    """
    output = _run_git(["rev-list", "--max-parents=0", commit_sha], cwd=root).decode("utf-8")
    return read_commit_metadata(root, output.split()[0]).created_at


def _parse_author_timestamp(author_line: str) -> datetime:
    """`author_line` is `<name> <email> <unix-seconds> <tz-offset>`."""
    parts = author_line.rsplit(" ", 2)
    return datetime.fromtimestamp(int(parts[-2]), tz=UTC)


def network_in_commit(
    root: Path, name_segment: str, commit_sha: str, limits: DuckdbLimits
) -> NetworkModel:
    """The segments in a ref are one-way, so names come from the stored network."""
    document = json.loads(read_blob_at_path(root, commit_sha, f"{name_segment}.json"))
    if not holds_a_partition(document):
        return NetworkModel.model_validate(restore_long_series(document, ()))
    with tempfile.TemporaryDirectory() as scratch:
        dataset = series_extracted_to(root, commit_sha, Path(scratch), limits)
        return NetworkModel.model_validate(restore_long_series(document, dataset.read()))


def series_extracted_to(
    root: Path, commit_sha: str, scratch: Path, limits: DuckdbLimits
) -> SeriesDataset:
    """Whatever this commit holds under the series directory, as files.

    git writes each blob straight to disk, so one partition never has to be held in
    memory, let alone all of them.
    """
    dataset = SeriesDataset(scratch / SERIES_DIRECTORY, limits)
    for path in list_paths_under(root, commit_sha, SERIES_DIRECTORY):
        relative = path[len(SERIES_DIRECTORY) + 1 :]
        extract_blob_to(root, commit_sha, path, dataset.path_for(relative))
    return dataset


def read_blob_at_path(root: Path, commit_sha: str, entry_name: str) -> bytes:
    return _run_git(["cat-file", "-p", f"{commit_sha}:{entry_name}"], cwd=root)


def extract_blob_to(root: Path, commit_sha: str, entry_name: str, destination: Path) -> None:
    run_git_into(
        ["cat-file", "-p", f"{commit_sha}:{entry_name}"], cwd=root, destination=destination
    )


UNBORN = "0" * 40
"""The object id `update-ref` reads as "this ref must not exist yet"."""


def _run_ref_transaction(root: Path, commands: list[str]) -> None:
    if not commands:
        return
    stdin = "".join(f"{command}\n" for command in commands)
    _run_git(["update-ref", "--stdin"], cwd=root, input_bytes=stdin.encode("utf-8"))


def _migrate_if_needed(root: Path) -> None:
    if resolve_ref(root, ref_migrated()) is not None:
        logger.debug("warehouse migration already complete; skipping")
        return

    network_files = network_records(root)
    project_files = project_records(root)
    if not network_files and not project_files:
        # Marked here, not left unset: once this warehouse starts writing its own
        # JSON-layout mirror of "current", a later construction finding those files
        # must not mistake them for a pre-existing NON_VERSIONED warehouse and
        # re-import them.
        logger.debug("no pre-existing warehouse files to migrate")
        _mark_migrated(root, 0, 0)
        return

    _migrate_all(root, network_files, project_files)


def _migrate_all(root: Path, network_files: list[Path], project_files: list[Path]) -> None:
    logger.info(
        "migrating existing JSON warehouse at %s: %d network(s), %d project(s)",
        root,
        len(network_files),
        len(project_files),
    )
    for path in network_files:
        _migrate_network_file(root, path)
    for path in project_files:
        _migrate_project_file(root, path)
    _mark_migrated(root, len(network_files), len(project_files))


def _migrate_network_file(root: Path, path: Path) -> None:
    stored = StoredNetwork.load(path, DuckdbLimits.under(root))
    network = stored.network
    key = network.network_key
    project, name = project_segment(key.project), encode_segment(key.name)
    current_ref = f"{REF_ROOT}/networks/{project}/{name}/current"
    current_sha = resolve_ref(root, current_ref)
    if current_sha is not None:
        _report_a_diverged_record(root, name, current_sha, network)
        return
    commit_sha = _commit_network(root, name, network, stored.created_at)
    version_ref = f"{REF_ROOT}/networks/{project}/{name}/versions/{commit_sha}"
    update_refs(
        root,
        [
            RefUpdate(version_ref, commit_sha, UNBORN),
            RefUpdate(current_ref, commit_sha, UNBORN),
        ],
    )
    logger.info("imported network %r (project %r)", key.name, key.project)


def _report_a_diverged_record(
    root: Path, name_segment: str, current_sha: str, network: NetworkModel
) -> None:
    """git keeps its own version of a network it already holds, so a record that moved
    on while the deployment read it through the JSON adapter is not imported.
    """
    # Serialised rather than compared with ==, which ignores the status and the metadata.
    at_tip = network_in_commit(root, name_segment, current_sha, DuckdbLimits.under(root))
    if at_tip.model_dump_json() == network.model_dump_json():
        logger.debug("network %r is already imported and unchanged", network.name)
        return
    logger.warning(
        "network %r (project %r) differs from the version git already holds; git's "
        "version stands and the record on disk is not imported",
        network.name,
        network.project_name,
    )


def _commit_network(
    root: Path, name_segment: str, network: NetworkModel, created_at: datetime
) -> str:
    """The pre-migration JSON file stores no title/description/version_number -
    there is no version block left to read them from - so the first commit a
    migration produces always carries these fixed values."""
    split = split_long_series(network.model_dump(mode="json"))
    tree_sha = write_network_tree(root, name_segment, split, DuckdbLimits.under(root))
    return _commit_tree(
        root,
        tree_sha,
        None,
        "",
        "",
        _MIGRATED_VERSION_NUMBER,
        author_date=created_at,
        status=network.status.value,
    )


def _migrate_project_file(root: Path, path: Path) -> None:
    project = ProjectModel.model_validate_json(path.read_text(encoding="utf-8"))
    segment = project_segment(project.name)
    ref = f"{REF_ROOT}/projects/{segment}/current"
    if resolve_ref(root, ref) is not None:
        logger.debug("project %r is already imported", project.name)
        return
    commit_sha = _commit_project(root, segment, project, path.stat().st_mtime)
    update_refs(root, [RefUpdate(ref, commit_sha)])
    logger.info("imported project %r", project.name)


def _commit_project(root: Path, segment: str, project: ProjectModel, mtime: float) -> str:
    content = project.model_dump_json(indent=2) + "\n"
    tree_sha = write_tree(root, {f"{segment}.json": hash_object(root, content.encode())})
    return _commit_tree(
        root,
        tree_sha,
        None,
        _GENERIC_PROJECT_TITLE,
        "",
        _MIGRATED_VERSION_NUMBER,
        author_date=datetime.fromtimestamp(mtime, tz=UTC),
    )


def _mark_migrated(root: Path, network_count: int, project_count: int) -> None:
    note = f"migrated {network_count} network(s) and {project_count} project(s)\n"
    blob_sha = (
        _run_git(["hash-object", "-w", "--stdin"], cwd=root, input_bytes=note.encode("utf-8"))
        .decode()
        .strip()
    )
    update_refs(root, [RefUpdate(ref_migrated(), blob_sha)])


def _split_ref_sha(line: str) -> tuple[str, str]:
    ref, sha = line.split(" ", 1)
    return ref, sha
