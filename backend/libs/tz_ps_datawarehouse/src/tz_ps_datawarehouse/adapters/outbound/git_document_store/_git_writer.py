from __future__ import annotations

import contextlib
import logging
import os
import subprocess
import tempfile
import threading
import weakref
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import IO

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_objects import (
    build_tree_content,
    write_loose_object,
    write_nested_tree,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import (
    FileStamp,
    read_file_stamp,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._process_starter import (
    run_on_the_starter_thread,
)
from tz_ps_datawarehouse.errors import GitCommandError

logger = logging.getLogger(__name__)

_COMMAND = ["update-ref", "--stdin"]
PACKED_REFS_TIMEOUT_SECONDS = 10
# Past the packed-refs timeout: git reads the end of its input only once a prepare waiting
# on ``packed-refs.lock`` returns, and a kill before then strands the ref locks it holds.
_EXIT_SECONDS = PACKED_REFS_TIMEOUT_SECONDS + 5.0


class GitWriter:
    """Writes objects as loose files from this process, and runs ref transactions through
    one long-lived ``git update-ref --stdin`` for one repository.

    Git keeps ``packed-refs`` until its size or modified time changes, and would check an
    expected value against a rewrite of the same size within the same second as the old
    file, so the writer starts a fresh process when ``packed-refs`` changed since its last
    transaction, and runs a transaction once more in a fresh process when ``packed-refs``
    changed while it was prepared, whether its prepare failed or it was aborted. One
    transaction runs at a time under a lock that is never held while another lock is taken.
    ``update-ref --stdin`` exits on a transaction that fails, a moved ref included, so a
    failure or a broken reply ends the process and raises, and the next transaction starts a
    fresh one. The process ends on ``stop``, or when the writer is garbage collected."""

    def __init__(
        self, root: Path, build_command: Callable[[list[str]], list[str]], unset: Sequence[str]
    ) -> None:
        self._git_dir = (root / ".git").absolute()
        self._packed_refs = self._git_dir / "packed-refs"
        self._packed_refs_seen: FileStamp | None = None
        self._build_command = build_command
        self._unset = tuple(unset)
        self._lock = threading.Lock()
        self._process: subprocess.Popen[bytes] | None = None
        self._errors: IO[bytes] | None = None
        self._finalizer: weakref.finalize[..., GitWriter] | None = None

    def write_blob(self, content: bytes) -> str:
        return write_loose_object(self._git_dir, "blob", content)

    def write_tree(self, files: Mapping[str, str]) -> str:
        return write_nested_tree(self._git_dir, files)

    def write_flat_tree(self, entries: Sequence[tuple[str, str, str]]) -> str:
        """Takes a directory's mode as ``ls-tree`` prints it, ``040000``, or as a tree
        stores it, ``40000``."""
        stored = [(mode.lstrip("0"), name, object_id) for mode, name, object_id in entries]
        return write_loose_object(self._git_dir, "tree", build_tree_content(stored))

    def write_commit(self, content: bytes) -> str:
        return write_loose_object(self._git_dir, "commit", content)

    def run_ref_transaction(self, commands: Sequence[str]) -> None:
        if not commands:
            return
        if any(character in command for command in commands for character in "\n\r\0"):
            raise ValueError("a ref command cannot hold a line break")
        logger.debug("running a ref transaction of %d commands", len(commands))
        with self._lock:
            for attempt in range(2):
                if self._run_transaction_once(commands, can_retry=attempt == 0):
                    return
            raise_logged(
                logger,
                GitCommandError(
                    [*_COMMAND, f"{len(commands)} commands"],
                    1,
                    "packed-refs changed while it was prepared",
                ),
            )

    def _run_transaction_once(self, commands: Sequence[str], *, can_retry: bool) -> bool:
        before = read_file_stamp(self._packed_refs)
        if before != self._packed_refs_seen:
            self._discard_process()
        self._packed_refs_seen = before
        try:
            process = self._process or self._start()
            assert self._errors is not None
            # Git shares the file's offset, so it writes the next transaction's stderr from
            # the start, and a long-lived process keeps one transaction's worth.
            self._errors.seek(0)
            self._errors.truncate()
            try:
                _read_reply(process, b"start\n", b"start: ok\n")
            except (OSError, ValueError):
                # No ref change has been sent yet, so a fresh process can run it all.
                if can_retry:
                    self._discard_process()
                    return False
                raise
            updates = "".join(f"{command}\n" for command in commands).encode()
            try:
                _read_reply(process, updates + b"prepare\n", b"prepare: ok\n")
            except (OSError, ValueError):
                if can_retry and read_file_stamp(self._packed_refs) != before:
                    self._discard_process()
                    return False
                raise
            if read_file_stamp(self._packed_refs) != before:
                _read_reply(process, b"abort\n", b"abort: ok\n")
                self._discard_process()
                return False
            _read_reply(process, b"commit\n", b"commit: ok\n")
        except BaseException as failure:
            returncode, message = self._discard_process()
            if isinstance(failure, (OSError, ValueError)):
                raise_logged(
                    logger,
                    GitCommandError(
                        [*_COMMAND, f"{len(commands)} commands"],
                        returncode,
                        message or str(failure),
                    ),
                    failure,
                )
            raise
        return True

    def stop(self) -> None:
        with self._lock:
            self._discard_process()

    def _start(self) -> subprocess.Popen[bytes]:
        environment = {name: value for name, value in os.environ.items() if name not in self._unset}
        environment["GIT_DIR"] = str(self._git_dir)
        logger.debug("starting git update-ref --stdin (GIT_DIR=%s)", self._git_dir)
        # A file, not a pipe: a warning git writes while it runs could fill a pipe nobody
        # reads until the process ends, and block it.
        errors = tempfile.TemporaryFile()  # noqa: SIM115 - it lives as long as the process
        try:
            # A working directory outside the repository, because Windows cannot remove a
            # directory that is a process's working directory.
            process = run_on_the_starter_thread(
                lambda: subprocess.Popen(
                    self._build_command(
                        ["-c", f"core.packedRefsTimeout={PACKED_REFS_TIMEOUT_SECONDS * 1000}"]
                        + _COMMAND
                    ),
                    cwd=tempfile.gettempdir(),
                    env=environment,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=errors,
                )
            )
        except BaseException:
            errors.close()
            raise
        self._process, self._errors = process, errors
        self._finalizer = weakref.finalize(self, _stop_git_process, process, errors)
        return process

    def _discard_process(self) -> tuple[int, str]:
        """Git's exit code, and what it wrote to stderr in the last transaction."""
        process, self._process = self._process, None
        errors, self._errors = self._errors, None
        if self._finalizer is not None:
            self._finalizer.detach()
            self._finalizer = None
        if process is None or errors is None:
            return 1, ""
        return _stop_git_process(process, errors)


def _read_reply(process: subprocess.Popen[bytes], request: bytes, reply: bytes) -> None:
    assert process.stdin is not None and process.stdout is not None
    # Past stdin's buffer, so that closing stdin can never send a ``commit`` an interrupt
    # left in it.
    sent = memoryview(request)
    while sent:
        sent = sent[os.write(process.stdin.fileno(), sent) :]
    answer = process.stdout.readline()
    if answer != reply:
        raise BrokenPipeError(f"git update-ref answered {answer!r} where it owed {reply!r}")


def _stop_git_process(process: subprocess.Popen[bytes], errors: IO[bytes]) -> tuple[int, str]:
    # Git aborts an open transaction and removes its lock files when its input ends. A
    # killed git leaves them, and they refuse every later update of those refs.
    if process.stdin is not None:
        with contextlib.suppress(OSError):
            process.stdin.close()
    try:
        returncode = process.wait(_EXIT_SECONDS)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(OSError):
            process.kill()
        returncode = process.wait()
    message = ""
    with contextlib.suppress(OSError):
        errors.seek(0)
        message = errors.read().decode("utf-8", errors="replace").strip()
    for stream in (process.stdout, errors):
        if stream is not None:
            with contextlib.suppress(OSError):
                stream.close()
    return returncode, message
