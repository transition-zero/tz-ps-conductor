from __future__ import annotations

import contextlib
import logging
import os
import subprocess
import tempfile
import threading
import weakref
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import IO, NamedTuple

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store._process_starter import (
    run_on_the_starter_thread,
)
from tz_ps_datawarehouse.errors import GitCommandError

logger = logging.getLogger(__name__)

_COMMAND = ["cat-file", "--batch-command"]
_OBJECT_KINDS = frozenset({"blob", "tree", "commit", "tag"})
_NANOSECONDS = 1_000_000_000


class FileStamp(NamedTuple):
    size: int
    modified_ns: int
    identity: int
    """``pack-refs`` replaces the file by a rename, which a coarse modified time can hide."""

    def is_alike_to_git(self, other: FileStamp) -> bool:
        """Git for Windows keeps a file's modified time to the second."""
        return (
            self.size == other.size
            and self.modified_ns // _NANOSECONDS == other.modified_ns // _NANOSECONDS
        )


def read_file_stamp(path: Path) -> FileStamp | None:
    try:
        found = path.stat()
    except (FileNotFoundError, NotADirectoryError):
        return None
    return FileStamp(found.st_size, found.st_mtime_ns, found.st_ino)


class GitObject(NamedTuple):
    kind: str
    content: bytes
    size: int
    """The object's size in bytes, which git reports for a read of its name alone, so a
    caller that needs the size only takes no content and starts no process."""


class GitReader:
    """One long-lived ``git cat-file --batch-command`` for one repository, answering a read
    without starting a process for it.

    It sees what any process writes, refs and packed refs included. Git reads a loose ref
    afresh for each request, but keeps ``packed-refs`` until its size or modified time
    changes, and would read a rewrite of the same size within the same second as the old
    file for good, so the reader starts a fresh process when it sees one. One request runs
    at a time under a lock that is never held while another lock is taken. A reply that
    breaks, or one an interrupt leaves part read, kills the process and raises, and the
    next request starts a fresh one. The process ends on ``stop``, or when the reader is
    garbage collected."""

    def __init__(
        self, root: Path, build_command: Callable[[list[str]], list[str]], unset: Sequence[str]
    ) -> None:
        self._git_dir = str((root / ".git").absolute())
        self._packed_refs = Path(self._git_dir) / "packed-refs"
        self._packed_refs_read: FileStamp | None = None
        self._build_command = build_command
        self._unset = tuple(unset)
        self._lock = threading.Lock()
        self._process: subprocess.Popen[bytes] | None = None
        self._finalizer: weakref.finalize[..., GitReader] | None = None

    def find_object_name(self, revision: str) -> str | None:
        """The object id ``revision`` names, or None where it names none."""
        found = self._run_request("info", revision)
        return None if found is None else found[0]

    def read_object(self, revision: str) -> GitObject | None:
        """The object ``revision`` names, or None where it names none."""
        found = self._run_request("contents", revision)
        return None if found is None else found[1]

    def find_object_size(self, revision: str) -> int | None:
        """The size in bytes of the object ``revision`` names, or None where it names none.
        It reads no content, so the size of a large object costs what a small one costs."""
        found = self._run_request("info", revision)
        return None if found is None else found[1].size

    def stop(self) -> None:
        with self._lock:
            self._discard_process()

    def _run_request(self, request: str, revision: str) -> tuple[str, GitObject] | None:
        # A line break would end the request early and leave a second reply in the pipe.
        if any(character in revision for character in "\n\r\0"):
            return None
        logger.debug("asking git cat-file %s %s", request, revision)
        with self._lock:
            before = read_file_stamp(self._packed_refs)
            if (
                before is not None
                and self._packed_refs_read is not None
                and before != self._packed_refs_read
                and before.is_alike_to_git(self._packed_refs_read)
            ):
                self._discard_process()
            try:
                process = self._process or self._start()
                answer = _read_reply(process, f"{request} {revision}\n", request == "contents")
            except BaseException as failure:
                self._discard_process()
                if isinstance(failure, (OSError, ValueError)):
                    raise_logged(
                        logger,
                        GitCommandError([*_COMMAND, request, revision], 1, str(failure)),
                        failure,
                    )
                raise
            after = read_file_stamp(self._packed_refs)
            if before != after:
                # Which of the two git read is unknown.
                self._discard_process()
            self._packed_refs_read = after
        logger.debug("git cat-file %s %s answered", request, revision)
        return answer

    def _start(self) -> subprocess.Popen[bytes]:
        environment = {name: value for name, value in os.environ.items() if name not in self._unset}
        environment["GIT_DIR"] = self._git_dir
        logger.debug("starting git cat-file --batch-command (GIT_DIR=%s)", self._git_dir)
        # A working directory outside the repository, because Windows cannot remove a
        # directory that is a process's working directory.
        process = run_on_the_starter_thread(
            lambda: subprocess.Popen(
                self._build_command(_COMMAND),
                cwd=tempfile.gettempdir(),
                env=environment,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
        )
        self._process = process
        self._finalizer = weakref.finalize(self, _stop_git_process, process)
        return process

    def _discard_process(self) -> None:
        process, self._process = self._process, None
        if self._finalizer is not None:
            self._finalizer.detach()
            self._finalizer = None
        if process is not None:
            _stop_git_process(process)


def _read_reply(
    process: subprocess.Popen[bytes], request: str, wants_content: bool
) -> tuple[str, GitObject] | None:
    """Every reply is read to its end, even one nobody wants: git blocks on a full pipe,
    and a Windows pipe holds about 4 KB."""
    assert process.stdin is not None and process.stdout is not None
    process.stdin.write(request.encode("utf-8"))
    process.stdin.flush()
    header = process.stdout.readline()
    if not header.endswith(b"\n"):
        raise BrokenPipeError("git cat-file ended before it answered")
    # A missing name is echoed back, and a path in it may hold spaces, so the size is read
    # from the right.
    parts = header.decode("utf-8", errors="replace").rstrip("\n").rsplit(" ", 2)
    if len(parts) != 3 or not parts[2].isdigit() or parts[1] not in _OBJECT_KINDS:
        if header.rstrip(b"\n").endswith((b" missing", b" ambiguous")):
            return None
        raise ValueError(f"git cat-file answered {header!r}")
    name, kind, size = parts
    if not wants_content:
        return name, GitObject(kind, b"", int(size))
    content = _read_exactly(process.stdout, int(size))
    if process.stdout.read(1) != b"\n":
        raise BrokenPipeError("git cat-file's reply did not end with a line break")
    return name, GitObject(kind, content, int(size))


def _read_exactly(stream: IO[bytes], size: int) -> bytes:
    parts = []
    remaining = size
    while remaining:
        block = stream.read(remaining)
        if not block:
            raise BrokenPipeError("git cat-file ended part way through an object")
        parts.append(block)
        remaining -= len(block)
    return b"".join(parts)


def _stop_git_process(process: subprocess.Popen[bytes]) -> None:
    with contextlib.suppress(OSError):
        process.kill()
    process.wait()
    for stream in (process.stdin, process.stdout):
        if stream is not None:
            with contextlib.suppress(OSError):
                stream.close()
