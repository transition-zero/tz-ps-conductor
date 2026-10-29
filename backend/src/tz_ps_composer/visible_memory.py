from __future__ import annotations

import os
import sys
from pathlib import Path

CGROUP_ROOT = Path("/sys/fs/cgroup")

_V1_NO_LIMIT_FLOOR = 2**62
"""cgroup v1 writes "no limit" as the largest page-aligned 64-bit count,
9223372036854771712, which no real limit comes near."""


def read_visible_memory_bytes(cgroup_root: Path = CGROUP_ROOT) -> int:
    """The container's limit when one is set, else the machine's total."""
    machine = read_machine_memory_bytes()
    limit = find_cgroup_memory_limit_bytes(cgroup_root)
    return machine if limit is None else min(limit, machine)


def find_cgroup_memory_limit_bytes(cgroup_root: Path) -> int | None:
    for path in (cgroup_root / "memory.max", cgroup_root / "memory" / "memory.limit_in_bytes"):
        try:
            text = path.read_text().strip()
        except OSError:
            continue
        if text == "max":
            return None
        limit = int(text)
        return None if limit >= _V1_NO_LIMIT_FLOOR else limit
    return None


if sys.platform == "win32":
    import ctypes

    class _MemoryStatusEx(ctypes.Structure):
        _fields_ = (
            ("dwLength", ctypes.c_ulong),
            ("dwMemoryLoad", ctypes.c_ulong),
            ("ullTotalPhys", ctypes.c_ulonglong),
            ("ullAvailPhys", ctypes.c_ulonglong),
            ("ullTotalPageFile", ctypes.c_ulonglong),
            ("ullAvailPageFile", ctypes.c_ulonglong),
            ("ullTotalVirtual", ctypes.c_ulonglong),
            ("ullAvailVirtual", ctypes.c_ulonglong),
            ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        )

    def read_machine_memory_bytes() -> int:
        status = _MemoryStatusEx()
        status.dwLength = ctypes.sizeof(_MemoryStatusEx)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            raise ctypes.WinError()
        return int(status.ullTotalPhys)

else:

    def read_machine_memory_bytes() -> int:
        return os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
