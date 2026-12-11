from __future__ import annotations

import os
import sys
from pathlib import Path

_BYTES_PER_KIB = 1024

# The fields of /proc/<pid>/status that phys_footprint counts on macOS: the file pages a
# process maps are left out, because the kernel can drop them.
_FOOTPRINT_STATUS_FIELDS = ("RssAnon:", "RssShmem:", "VmSwap:")

_held_bytes_at_limit = 0


def set_held_memory_at_limit(held_bytes: int) -> None:
    """The memory limit must call this as it applies, because it counts from there."""
    global _held_bytes_at_limit
    _held_bytes_at_limit = held_bytes


def read_held_memory_bytes() -> int:
    """What this process holds above what it held when its memory limit applied, or all of
    it with no limit: the commit charge on Windows, and the footprint elsewhere."""
    return read_process_memory_bytes() - _held_bytes_at_limit


def read_process_memory_bytes() -> int:
    if sys.platform == "win32":
        return read_committed_size()
    return read_footprint(os.getpid())


def read_footprint(pid: int) -> int:
    """macOS's ``phys_footprint``, and on Linux the resident anonymous and shared memory
    and the swap. Not on Windows."""
    if sys.platform == "darwin":
        return _read_phys_footprint(pid)
    return read_status_sizes(pid, _FOOTPRINT_STATUS_FIELDS)


def read_status_sizes(pid: int, fields: tuple[str, ...]) -> int:
    """A field a kernel does not report counts as none; each is in KiB."""
    lines = Path(f"/proc/{pid}/status").read_text().splitlines()
    return _BYTES_PER_KIB * sum(int(line.split()[1]) for line in lines if line.startswith(fields))


if sys.platform == "darwin":
    import ctypes

    # sys/resource.h
    _RUSAGE_INFO_V0 = 0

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

    def read_committed_size() -> int:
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
