from __future__ import annotations

from pathlib import Path

import pytest

from tz_ps_conductor import visible_memory
from tz_ps_conductor.visible_memory import find_cgroup_memory_limit_bytes, read_visible_memory_bytes

GIB = 1024**3
_V1_NO_LIMIT = "9223372036854771712"


def _write_v2(cgroup_root: Path, text: str) -> None:
    (cgroup_root / "memory.max").write_text(text)


def _write_v1(cgroup_root: Path, text: str) -> None:
    (cgroup_root / "memory").mkdir()
    (cgroup_root / "memory" / "memory.limit_in_bytes").write_text(text)


def test_v2_max_is_no_limit(tmp_path: Path) -> None:
    _write_v2(tmp_path, "max\n")

    assert find_cgroup_memory_limit_bytes(tmp_path) is None


def test_v2_a_number_is_the_limit(tmp_path: Path) -> None:
    _write_v2(tmp_path, f"{2 * GIB}\n")

    assert find_cgroup_memory_limit_bytes(tmp_path) == 2 * GIB


def test_v1_a_huge_number_is_no_limit(tmp_path: Path) -> None:
    _write_v1(tmp_path, f"{_V1_NO_LIMIT}\n")

    assert find_cgroup_memory_limit_bytes(tmp_path) is None


def test_v1_a_number_is_the_limit(tmp_path: Path) -> None:
    _write_v1(tmp_path, f"{2 * GIB}\n")

    assert find_cgroup_memory_limit_bytes(tmp_path) == 2 * GIB


def test_no_cgroup_files_is_no_limit(tmp_path: Path) -> None:
    assert find_cgroup_memory_limit_bytes(tmp_path) is None


def test_the_visible_memory_is_the_cgroup_limit_when_one_is_set(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setattr(visible_memory, "read_machine_memory_bytes", lambda: 32 * GIB)
    _write_v2(tmp_path, f"{2 * GIB}\n")

    # Act
    seen = read_visible_memory_bytes(tmp_path)

    # Assert
    assert seen == 2 * GIB


def test_the_visible_memory_is_the_machine_total_without_a_cgroup_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setattr(visible_memory, "read_machine_memory_bytes", lambda: 32 * GIB)
    _write_v2(tmp_path, "max\n")

    # Act
    seen = read_visible_memory_bytes(tmp_path)

    # Assert
    assert seen == 32 * GIB


def test_the_machine_total_is_read() -> None:
    assert visible_memory.read_machine_memory_bytes() > 0
