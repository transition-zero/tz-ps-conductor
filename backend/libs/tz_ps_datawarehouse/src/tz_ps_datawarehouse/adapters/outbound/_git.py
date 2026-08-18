"""Low-level git plumbing shared by the git-backed warehouse adapters.

Uses git plumbing commands (hash-object, mktree, commit-tree, update-ref,
for-each-ref, rev-parse, cat-file) against the object store and refs
directly - never a working tree or content-mutating porcelain commands
like `git commit`/`git checkout`. Two narrow exceptions read/write
repository setup rather than content: `git init` (ensure_repo, to create
the repository) and `git config --get` (_config_value, to read the
machine's committer identity). Every function takes the warehouse root as
`root`/`cwd`; every git invocation here is scoped to that repository.

Git is the sole source of truth for content: callers never read a file
off disk for anything a Protocol method returns. Each version's commit
tree is a single-entry tree (just that network's own blob) rather than a
copy of the parent's whole tree - nothing ever reads one network's data
through another network's tree, so there is no need to reconstruct a
shared, repo-wide snapshot on every write.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import NamedTuple

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError

logger = logging.getLogger(__name__)

_REF_ROOT = "refs/tz-ps-warehouse"
_BOT_NAME = "TZ PS Composer"
_BOT_EMAIL = "warehouse@transitionzero.org"
_VERSION_NUMBER_TRAILER = "Version-Number"


def assert_git_installed() -> None:
    """Raise GitNotInstalledError if the `git` binary isn't on PATH."""
    if shutil.which("git") is None:
        log_and_raise(logger, GitNotInstalledError())
    logger.debug("git binary found")


def run_git(
    args: list[str],
    *,
    cwd: Path,
    input_bytes: bytes | None = None,
    env: Mapping[str, str] | None = None,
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
    logger.debug("git %s exited %d", args[0], result.returncode)
    if result.returncode != 0:
        stderr = result.stderr.decode("utf-8", errors="replace").strip()
        log_and_raise(logger, GitCommandError(args, result.returncode, stderr))
    return result.stdout


def ensure_repo(root: Path) -> bool:
    """Ensure `root` is a git repository, initializing it if needed.

    Returns True if `root` was newly initialized (no prior `.git`), False
    if it was already a git repository. Checked directly via `.git`
    rather than `git rev-parse --git-dir`, which would otherwise walk up
    to an ancestor repository if `root` happens to be nested inside one.
    """
    root.mkdir(parents=True, exist_ok=True)
    if (root / ".git").exists():
        logger.debug("%s is already a git repository", root)
        _allow_long_paths(root)
        return False
    logger.info("initializing git repository at %s", root)
    run_git(["init", "--quiet"], cwd=root)
    _allow_long_paths(root)
    return True


def _allow_long_paths(root: Path) -> None:
    """A ref nests two encoded segments and a 40-character commit id, which
    passes Windows' 260-character limit on names well short of the length
    the models allow; git enforces that limit itself unless told not to."""
    run_git(["config", "core.longpaths", "true"], cwd=root)


@dataclass(frozen=True)
class CommitIdentity:
    name: str
    email: str


def resolve_commit_identity(root: Path) -> CommitIdentity:
    """The identity to author/commit as: the machine's configured git
    user.name/user.email if both are set, else a fixed bot identity.

    Never mixes one real value with a fake one - if either is unset, both
    fall back together.
    """
    name = _config_value(root, "user.name")
    email = _config_value(root, "user.email")
    if name and email:
        logger.debug("using configured git identity %s <%s>", name, email)
        return CommitIdentity(name=name, email=email)
    logger.debug("falling back to bot commit identity")
    return CommitIdentity(name=_BOT_NAME, email=_BOT_EMAIL)


def _config_value(root: Path, key: str) -> str | None:
    """A single git config value, or None if unset - a missing key is a
    normal outcome here, not a failure, so this bypasses run_git()'s
    raise-on-nonzero-exit behaviour. Still logs at DEBUG around the
    subprocess call like every other git invocation in this module."""
    args = ["config", "--get", key]
    logger.debug("running git %s (cwd=%s)", " ".join(args), root)
    result = subprocess.run(["git", *args], cwd=root, capture_output=True)
    logger.debug("git %s exited %d", args[0], result.returncode)
    if result.returncode != 0:
        return None
    value = result.stdout.decode("utf-8").strip()
    return value or None


def hash_object(root: Path, data: bytes) -> str:
    return run_git(["hash-object", "-w", "--stdin"], cwd=root, input_bytes=data).decode().strip()


def write_single_entry_tree(root: Path, entry_name: str, blob_sha: str) -> str:
    """A fresh tree containing just one blob at `entry_name` - independent
    of whatever tree any other commit uses."""
    if any(ch in entry_name for ch in ("\n", "\r", "\t")):
        raise ValueError(f"entry_name {entry_name!r} is not a valid git tree entry name")
    line = f"100644 blob {blob_sha}\t{entry_name}\n"
    return run_git(["mktree"], cwd=root, input_bytes=line.encode("utf-8")).decode().strip()


def _build_message(title: str, description: str, version_number: int) -> str:
    parts = [title]
    if description:
        parts.append("")
        parts.append(description)
    parts.append("")
    parts.append(f"{_VERSION_NUMBER_TRAILER}: {version_number}")
    return "\n".join(parts) + "\n"


def commit_tree(
    root: Path,
    tree_sha: str,
    parent_sha: str | None,
    title: str,
    description: str,
    version_number: int,
    identity: CommitIdentity,
    *,
    author_date: datetime | None = None,
) -> str:
    """Create a commit. `author_date`, when given, pins both the author
    and committer timestamp (used by migration to preserve an imported
    version's original created_at instead of stamping "now"); omitted,
    git stamps the current time as usual."""
    message = _build_message(title, description, version_number)
    args = ["commit-tree", tree_sha]
    if parent_sha is not None:
        args += ["-p", parent_sha]
    env = {
        "GIT_AUTHOR_NAME": identity.name,
        "GIT_AUTHOR_EMAIL": identity.email,
        "GIT_COMMITTER_NAME": identity.name,
        "GIT_COMMITTER_EMAIL": identity.email,
    }
    if author_date is not None:
        stamp = f"{int(author_date.timestamp())} +0000"
        env["GIT_AUTHOR_DATE"] = stamp
        env["GIT_COMMITTER_DATE"] = stamp
    return run_git(args, cwd=root, input_bytes=message.encode("utf-8"), env=env).decode().strip()


@dataclass(frozen=True)
class CommitMetadata:
    title: str
    description: str
    version_number: int
    created_at: datetime
    parent_sha: str | None


def read_commit_metadata(root: Path, commit_sha: str) -> CommitMetadata:
    raw = run_git(["cat-file", "-p", commit_sha], cwd=root).decode("utf-8")
    header, _, message = raw.partition("\n\n")
    parent_sha: str | None = None
    author_line = ""
    for line in header.splitlines():
        if line.startswith("parent "):
            parent_sha = line.removeprefix("parent ").strip()
        elif line.startswith("author "):
            author_line = line.removeprefix("author ").strip()
    title, description, version_number = _parse_message(message)
    return CommitMetadata(
        title=title,
        description=description,
        version_number=version_number,
        created_at=_parse_author_timestamp(author_line),
        parent_sha=parent_sha,
    )


def _parse_message(message: str) -> tuple[str, str, int]:
    """Reverse of _build_message(): (title, description, version_number)."""
    lines = message.rstrip("\n").split("\n")
    trailer_prefix = f"{_VERSION_NUMBER_TRAILER}: "
    version_number = int(lines[-1][len(trailer_prefix) :])
    body_lines = lines[:-1]
    if body_lines and body_lines[-1] == "":
        body_lines = body_lines[:-1]
    if not body_lines:
        return "", "", version_number
    title = body_lines[0]
    description_lines = body_lines[1:]
    if description_lines and description_lines[0] == "":
        description_lines = description_lines[1:]
    return title, "\n".join(description_lines), version_number


def root_commit_date(root: Path, commit_sha: str) -> datetime:
    """When the first commit reachable from ``commit_sha`` was authored.

    Every version of a network descends from the same first commit, whichever tip is
    current, so this is when the record was created.
    """
    output = run_git(["rev-list", "--max-parents=0", commit_sha], cwd=root).decode("utf-8")
    return read_commit_metadata(root, output.split()[0]).created_at


def _parse_author_timestamp(author_line: str) -> datetime:
    """`author_line` is `<name> <email> <unix-seconds> <tz-offset>`."""
    parts = author_line.rsplit(" ", 2)
    return datetime.fromtimestamp(int(parts[-2]), tz=UTC)


def read_blob_at_path(root: Path, commit_sha: str, entry_name: str) -> bytes:
    return run_git(["cat-file", "-p", f"{commit_sha}:{entry_name}"], cwd=root)


UNBORN = "0" * 40
"""The object id `update-ref` reads as "this ref must not exist yet"."""


class RefUpdate(NamedTuple):
    ref: str
    sha: str
    expected: str
    """The sha the ref must already hold, or UNBORN for one that must not exist."""


def update_ref(root: Path, ref: str, sha: str) -> None:
    run_git(["update-ref", ref, sha], cwd=root)


def delete_ref(root: Path, ref: str) -> None:
    run_git(["update-ref", "-d", ref], cwd=root)


def update_refs(root: Path, updates: list[RefUpdate]) -> None:
    """Point every ref at its sha, or none of them.

    Refs that only mean something together - a version and the current
    pointer naming it - must not be observable apart, so they go through
    one `update-ref --stdin` transaction rather than a call each.

    Every update carries the value the ref must already hold, so a ref another
    writer moved in between fails the transaction instead of overwriting it.
    """
    _run_ref_transaction(
        root, [f"update {each.ref} {each.sha} {each.expected}" for each in updates]
    )


def delete_refs(root: Path, refs: list[str]) -> None:
    """Delete every ref, or none of them. See update_refs()."""
    _run_ref_transaction(root, [f"delete {ref}" for ref in refs])


def _run_ref_transaction(root: Path, commands: list[str]) -> None:
    if not commands:
        return
    stdin = "".join(f"{command}\n" for command in commands)
    run_git(["update-ref", "--stdin"], cwd=root, input_bytes=stdin.encode("utf-8"))


def resolve_ref(root: Path, ref: str) -> str | None:
    """The SHA `ref` points at, or None if it doesn't exist - a missing
    ref is a normal outcome, so this bypasses run_git()'s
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


def list_refs(root: Path, prefix: str) -> list[tuple[str, str]]:
    """(ref, sha) pairs for every ref under `prefix`."""
    output = run_git(
        ["for-each-ref", "--format=%(refname) %(objectname)", prefix], cwd=root
    ).decode("utf-8")
    refs = []
    for line in output.splitlines():
        if not line:
            continue
        ref, sha = line.split(" ", 1)
        refs.append((ref, sha))
    return refs


def network_current_ref(project_segment: str, name_segment: str) -> str:
    return f"{_REF_ROOT}/networks/{project_segment}/{name_segment}/current"


def network_version_ref(project_segment: str, name_segment: str, version_id: str) -> str:
    return f"{_REF_ROOT}/networks/{project_segment}/{name_segment}/versions/{version_id}"


def network_versions_prefix(project_segment: str, name_segment: str) -> str:
    return f"{_REF_ROOT}/networks/{project_segment}/{name_segment}/versions/"


def network_ref_glob_prefix() -> str:
    return f"{_REF_ROOT}/networks/"


def project_current_ref(name_segment: str) -> str:
    return f"{_REF_ROOT}/projects/{name_segment}/current"


def project_ref_glob_prefix() -> str:
    return f"{_REF_ROOT}/projects/"


def migration_marker_ref() -> str:
    """Points at a blob, not a commit: it records that the one-time import
    finished, and has no place in any record's history."""
    return f"{_REF_ROOT}/meta/migrated"
