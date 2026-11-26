"""Every process a solve process starts ends with it. On macOS and Linux the solve process
leads a process group of its own; on Windows the process that starts it holds it in a job
object, which ends every process in it when it is terminated or its handle closes."""

from __future__ import annotations

import multiprocessing.process
import os
import signal
import sys
import time
from collections.abc import Sequence

_POLL_SECONDS = 0.05
_IS_WINDOWS = sys.platform == "win32"


def start_a_process_group() -> None:
    """Call it first in the solve process, so every process it starts joins its group."""
    if sys.platform != "win32":
        os.setsid()


def kill_this_process_group() -> None:
    """In the solve process. Only a group the process leads: a process that never left the
    group of the process that started it would otherwise kill that one too."""
    if sys.platform != "win32" and os.getpgrp() == os.getpid():
        os.killpg(os.getpid(), signal.SIGKILL)


class SolveProcessGroup:
    """The solve process and every process it started. The group is named by the solve
    process's id, so signal it only while that id cannot be reused: before the solve process
    is joined, or while another member still holds the group."""

    def __init__(self, process: multiprocessing.process.BaseProcess) -> None:
        self._process = process
        self._job = _start_a_job_for(process) if _IS_WINDOWS else None
        self._is_closed = False

    def terminate(self) -> None:
        if self._is_closed:
            return
        if _IS_WINDOWS:
            if (job := self._job) is not None:
                _terminate_the_job(job)
            return
        self._kill_group(signal.SIGTERM)

    def kill(self) -> None:
        if self._is_closed:
            return
        if _IS_WINDOWS:
            if (job := self._job) is not None:
                _terminate_the_job(job)
            return
        self._kill_group(signal.SIGKILL)

    def has_ended(self) -> bool:
        if self._is_closed:
            return True
        if self._process.is_alive():
            return False
        if _IS_WINDOWS:
            # Closing the job's handle ends whatever the solve process left running.
            return True
        return not _has_group_members(self._pid)

    def close(self) -> None:
        """After the solve process is joined. A stop can still hold the group then, so a
        closed group has ended and takes no signal."""
        self._is_closed = True
        if self._job is not None:
            _close_the_job(self._job)
            self._job = None

    @property
    def _pid(self) -> int:
        pid = self._process.pid
        assert pid is not None, "the solve process has not started"
        return pid

    def _kill_group(self, signum: signal.Signals) -> None:
        try:
            os.killpg(self._pid, signum)
        except ProcessLookupError:
            # The solve process has not led a group of its own yet, or has already ended.
            if self._process.is_alive():
                os.kill(self._pid, signum)
        except PermissionError:
            # macOS refuses a group that holds only processes that have exited.
            pass


def end_process_groups(groups: Sequence[SolveProcessGroup], grace_seconds: float) -> None:
    """SIGTERM to each group, then SIGKILL to each that has not ended once the grace period
    has passed. Windows has no SIGTERM, so each job is terminated at once."""
    for group in groups:
        group.terminate()
    deadline = time.monotonic() + grace_seconds
    while time.monotonic() < deadline and not all(group.has_ended() for group in groups):
        time.sleep(_POLL_SECONDS)
    for group in groups:
        if not group.has_ended():
            group.kill()


def _has_group_members(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except (ProcessLookupError, PermissionError):
        # macOS answers PermissionError for a group that holds only processes that have
        # exited, which are this process's own children and so never another user's.
        return False
    return True


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    from tz_ps_runner.memory_limit import _ExtendedLimits

    # winnt.h
    _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
    _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
    _TERMINATED_EXIT_CODE = 1

    def _load_kernel32() -> ctypes.WinDLL:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        kernel32.SetInformationJobObject.argtypes = [
            wintypes.HANDLE,
            ctypes.c_int,
            ctypes.c_void_p,
            wintypes.DWORD,
        ]
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        return kernel32

    def _start_a_job_for(process: multiprocessing.process.BaseProcess) -> int:
        """The solve process's own memory limit is a second job, nested inside this one.
        On Windows ``sentinel`` is the process handle."""
        kernel32 = _load_kernel32()
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = _ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel32.SetInformationJobObject(
            job, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), ctypes.sizeof(limits)
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel32.AssignProcessToJobObject(job, process.sentinel):
            raise ctypes.WinError(ctypes.get_last_error())
        return int(job)

    def _terminate_the_job(job: int) -> None:
        _load_kernel32().TerminateJobObject(job, _TERMINATED_EXIT_CODE)

    def _close_the_job(job: int) -> None:
        _load_kernel32().CloseHandle(job)

else:

    def _start_a_job_for(process: multiprocessing.process.BaseProcess) -> int:
        raise AssertionError("a job object exists only on Windows")

    def _terminate_the_job(job: int) -> None:
        raise AssertionError("a job object exists only on Windows")

    def _close_the_job(job: int) -> None:
        raise AssertionError("a job object exists only on Windows")
