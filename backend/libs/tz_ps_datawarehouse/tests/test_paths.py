"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import threading
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound import _paths
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_segment,
    validate_path_segment,
)


class TestProjectSegment:
    def test_empty_string_maps_to_the_reserved_segment(self) -> None:
        assert project_segment("") == "__unassigned__"

    def test_a_real_name_passes_through_unchanged(self) -> None:
        assert project_segment("acme") == "acme"

    def test_rejects_a_path_traversal_name(self) -> None:
        with pytest.raises(ValueError, match="not a valid path segment"):
            project_segment("../escape")

    def test_rejects_the_reserved_segment_used_as_a_real_project_name(self) -> None:
        with pytest.raises(ValueError, match="reserved"):
            project_segment("__unassigned__")


class TestValidatePathSegment:
    def test_still_rejects_empty_string(self) -> None:
        # Unlike project_segment, the generic helper (used for network names,
        # which must always be real) has no "" special case.
        with pytest.raises(ValueError, match="not a valid path segment"):
            validate_path_segment("", "name")


class TestAtomicWrite:
    def test_serializes_concurrent_writers_via_a_lock(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Force a deterministic interleaving instead of hoping a real race
        # reproduces on timing alone: block the first writer mid-write and
        # confirm the module lock is held for the duration, so a second
        # writer genuinely can't touch the same temp file concurrently.
        path = tmp_path / "target.json"
        entered_write = threading.Event()
        release_write = threading.Event()
        real_write_text = Path.write_text

        def blocking_write_text(self: Path, data: str, *args: object, **kwargs: object) -> int:
            entered_write.set()
            release_write.wait(timeout=2)
            return real_write_text(self, data, *args, **kwargs)  # type: ignore[arg-type]

        monkeypatch.setattr(Path, "write_text", blocking_write_text)

        writer = threading.Thread(target=atomic_write, args=(path, "first"))
        writer.start()
        assert entered_write.wait(timeout=2), "writer never reached the write"

        assert _paths._write_lock.locked()

        release_write.set()
        writer.join(timeout=2)
        assert not writer.is_alive()
        assert path.read_text() == "first"
