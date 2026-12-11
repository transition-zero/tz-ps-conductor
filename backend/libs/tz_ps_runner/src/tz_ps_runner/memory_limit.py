"""The memory limit of a solve process.

Off Windows, the limit is a footprint ceiling, which the process that started the solve
watches: what the solve uses, not what it reserves. A hard limit at
``_HARD_LIMIT_FACTOR`` times the limit stops an allocation too large or too fast for the
watch, after which an allocation fails and Python raises ``MemoryError``. On Windows the
hard limit is the limit, and nothing watches.

Both count from what the process holds when they apply, because each platform counts
something a process already holds a lot of: Linux its data mappings, macOS its whole
virtual map and Windows its committed memory."""

from __future__ import annotations

import os
import sys

from tz_ps_solver_support.process_memory import (
    read_footprint,
    read_process_memory_bytes,
    read_status_sizes,
    set_held_memory_at_limit,
)

if sys.platform == "win32":
    from tz_ps_solver_support.process_memory import read_committed_size

__all__ = ["is_near_the_memory_limit", "limit_memory", "read_footprint"]

_HARD_LIMIT_FACTOR = 1 if sys.platform == "win32" else 2
"""Above the 1.1 to 1.4 times the footprint that a PyPSA solve reserves on macOS. Windows
counts committed memory, close enough to what a solve uses to stay the limit itself."""

_NEAR_THE_LIMIT_BYTES = 64 * 1024**2
"""More than most allocations that fail at the limit ask for: a thread stack is 8 MiB, and
DuckDB asks for far smaller blocks."""

_ceiling_bytes: int | None = None


def limit_memory(limit_bytes: int) -> int | None:
    """Answers the footprint ceiling for the starting process to watch, or None on
    Windows."""
    global _ceiling_bytes
    held_bytes = read_process_memory_bytes()
    set_held_memory_at_limit(held_bytes)
    ceiling = _read_counted_size() + _HARD_LIMIT_FACTOR * limit_bytes
    if sys.platform == "win32":
        _limit_with_a_job_object(ceiling)
        _ceiling_bytes = ceiling
        return None
    footprint_ceiling = held_bytes + limit_bytes
    _limit_with_rlimit(ceiling)
    _ceiling_bytes = ceiling
    return footprint_ceiling


def is_near_the_memory_limit() -> bool:
    """Near the hard limit. A library that fails to get memory may raise its own error,
    not ``MemoryError``, so a failure while this answers True is most likely one to get
    memory."""
    if _ceiling_bytes is None:
        return False
    return _read_counted_size() + _NEAR_THE_LIMIT_BYTES >= _ceiling_bytes


def _read_counted_size() -> int:
    if sys.platform == "win32":
        return read_committed_size()
    if sys.platform == "darwin":
        # Darwin checks RLIMIT_DATA against the whole virtual map, about 420 GiB at start.
        return _read_virtual_size()
    return _read_data_size()


def _limit_with_rlimit(limit_bytes: int) -> None:
    """``RLIMIT_DATA``, not ``RLIMIT_AS``: the address space counts every shared library
    and every reservation NumPy, DuckDB and HiGHS never touch."""
    import resource

    _, hard = resource.getrlimit(resource.RLIMIT_DATA)
    limit = limit_bytes if hard == resource.RLIM_INFINITY else min(limit_bytes, hard)
    resource.setrlimit(resource.RLIMIT_DATA, (limit, limit))


def _read_data_size() -> int:
    """``VmData`` is what Linux counts against ``RLIMIT_DATA``."""
    return read_status_sizes(os.getpid(), ("VmData:",))


if sys.platform == "darwin":
    import ctypes

    # mach/task_info.h
    _MACH_TASK_BASIC_INFO = 20
    _KERN_SUCCESS = 0

    class _TimeValue(ctypes.Structure):
        _fields_ = [("seconds", ctypes.c_int32), ("microseconds", ctypes.c_int32)]

    class _MachTaskBasicInfo(ctypes.Structure):
        _pack_ = 4
        _fields_ = [
            ("virtual_size", ctypes.c_uint64),
            ("resident_size", ctypes.c_uint64),
            ("resident_size_max", ctypes.c_uint64),
            ("user_time", _TimeValue),
            ("system_time", _TimeValue),
            ("policy", ctypes.c_int32),
            ("suspend_count", ctypes.c_int32),
        ]

    def _read_virtual_size() -> int:
        system = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
        task = ctypes.c_uint32.in_dll(system, "mach_task_self_")
        info = _MachTaskBasicInfo()
        count = ctypes.c_uint32(ctypes.sizeof(info) // ctypes.sizeof(ctypes.c_uint32))
        status = system.task_info(
            task, _MACH_TASK_BASIC_INFO, ctypes.byref(info), ctypes.byref(count)
        )
        if status != _KERN_SUCCESS:
            raise OSError(f"task_info failed with kern_return_t {status}")
        return int(info.virtual_size)


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    # winnt.h
    _JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100
    _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9

    class _IoCounters(ctypes.Structure):
        _fields_ = [
            ("ReadOperationCount", ctypes.c_ulonglong),
            ("WriteOperationCount", ctypes.c_ulonglong),
            ("OtherOperationCount", ctypes.c_ulonglong),
            ("ReadTransferCount", ctypes.c_ulonglong),
            ("WriteTransferCount", ctypes.c_ulonglong),
            ("OtherTransferCount", ctypes.c_ulonglong),
        ]

    class _BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class _ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", _BasicLimits),
            ("IoInfo", _IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    def _limit_with_a_job_object(limit_bytes: int) -> None:
        """The handle is never closed: the job, and its limit, then last as long as this
        process."""
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        kernel32.SetInformationJobObject.argtypes = [
            wintypes.HANDLE,
            ctypes.c_int,
            ctypes.c_void_p,
            wintypes.DWORD,
        ]
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = _ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_PROCESS_MEMORY
        limits.ProcessMemoryLimit = limit_bytes
        if not kernel32.SetInformationJobObject(
            job, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), ctypes.sizeof(limits)
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel32.AssignProcessToJobObject(job, kernel32.GetCurrentProcess()):
            raise ctypes.WinError(ctypes.get_last_error())
