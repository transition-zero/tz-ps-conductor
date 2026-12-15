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
from pathlib import Path

_BYTES_PER_KIB = 1024

_HARD_LIMIT_FACTOR = 1 if sys.platform == "win32" else 2
"""Above the 1.1 to 1.4 times the footprint that a PyPSA solve reserves on macOS. Windows
counts committed memory, close enough to what a solve uses to stay the limit itself."""

_NEAR_THE_LIMIT_BYTES = 64 * 1024**2
"""More than most allocations that fail at the limit ask for: a thread stack is 8 MiB, and
DuckDB asks for far smaller blocks."""

# The fields of /proc/<pid>/status that phys_footprint counts on macOS: the file pages a
# process maps are left out, because the kernel can drop them.
_FOOTPRINT_STATUS_FIELDS = ("RssAnon:", "RssShmem:", "VmSwap:")

_ceiling_bytes: int | None = None

_held_bytes_at_limit = 0


def limit_memory(limit_bytes: int) -> int | None:
    """Answers the footprint ceiling for the starting process to watch, or None on
    Windows."""
    global _ceiling_bytes, _held_bytes_at_limit
    held_bytes = read_process_memory_bytes()
    _held_bytes_at_limit = held_bytes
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


def read_held_memory_bytes() -> int:
    """What this process holds above what it held when its memory limit applied, or all of
    it with no limit: the commit charge on Windows, and the footprint elsewhere."""
    return read_process_memory_bytes() - _held_bytes_at_limit


def read_process_memory_bytes() -> int:
    if sys.platform == "win32":
        return _read_committed_size()
    return read_footprint(os.getpid())


def read_footprint(pid: int) -> int:
    """macOS's ``phys_footprint``, and on Linux the resident anonymous and shared memory
    and the swap. Not on Windows."""
    if sys.platform == "darwin":
        return _read_phys_footprint(pid)
    return _read_status_sizes(pid, _FOOTPRINT_STATUS_FIELDS)


def _read_counted_size() -> int:
    if sys.platform == "win32":
        return _read_committed_size()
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
    return _read_status_sizes(os.getpid(), ("VmData:",))


def _read_status_sizes(pid: int, fields: tuple[str, ...]) -> int:
    """A field a kernel does not report counts as none; each is in KiB."""
    lines = Path(f"/proc/{pid}/status").read_text().splitlines()
    return _BYTES_PER_KIB * sum(int(line.split()[1]) for line in lines if line.startswith(fields))


if sys.platform == "darwin":
    import ctypes

    # mach/task_info.h, and sys/resource.h
    _MACH_TASK_BASIC_INFO = 20
    _KERN_SUCCESS = 0
    _RUSAGE_INFO_V0 = 0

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

    class _RusageInfoV0(ctypes.Structure):
        _fields_ = [
            ("uuid", ctypes.c_uint8 * 16),
            ("user_time", ctypes.c_uint64),
            ("system_time", ctypes.c_uint64),
            ("pkg_idle_wkups", ctypes.c_uint64),
            ("interrupt_wkups", ctypes.c_uint64),
            ("pageins", ctypes.c_uint64),
            ("wired_size", ctypes.c_uint64),
            ("resident_size", ctypes.c_uint64),
            ("phys_footprint", ctypes.c_uint64),
            ("proc_start_abstime", ctypes.c_uint64),
            ("proc_exit_abstime", ctypes.c_uint64),
        ]

    def _read_phys_footprint(pid: int) -> int:
        system = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        info = _RusageInfoV0()
        if system.proc_pid_rusage(pid, _RUSAGE_INFO_V0, ctypes.byref(info)) != 0:
            raise OSError(ctypes.get_errno(), f"proc_pid_rusage failed for process {pid}")
        return int(info.phys_footprint)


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

    class _ProcessMemoryCounters(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("PageFaultCount", wintypes.DWORD),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
            ("PrivateUsage", ctypes.c_size_t),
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

    def _read_committed_size() -> int:
        """``PrivateUsage`` is the commit charge, which a Job Object's process limit counts."""
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.K32GetProcessMemoryInfo.argtypes = [
            wintypes.HANDLE,
            ctypes.c_void_p,
            wintypes.DWORD,
        ]
        counters = _ProcessMemoryCounters()
        counters.cb = ctypes.sizeof(counters)
        if not kernel32.K32GetProcessMemoryInfo(
            kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        return int(counters.PrivateUsage)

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
