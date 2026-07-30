"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import logging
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
    def test_serializes_writers_to_the_same_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Force a deterministic interleaving instead of hoping a real race
        # reproduces on timing alone: block the first writer mid-write and
        # confirm that path's lock is held for the duration, so a second
        # writer to the SAME path genuinely can't touch the same temp file
        # concurrently.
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

        assert _paths._lock_for(path).locked()

        release_write.set()
        writer.join(timeout=2)
        assert not writer.is_alive()
        assert path.read_text() == "first"

    def test_writers_to_different_paths_do_not_block_each_other(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        path_a = tmp_path / "a.json"
        path_b = tmp_path / "b.json"
        entered_write = threading.Event()
        release_write = threading.Event()
        real_write_text = Path.write_text

        def blocking_write_text(self: Path, data: str, *args: object, **kwargs: object) -> int:
            if self.name == "a.json.tmp":
                entered_write.set()
                release_write.wait(timeout=2)
            return real_write_text(self, data, *args, **kwargs)  # type: ignore[arg-type]

        monkeypatch.setattr(Path, "write_text", blocking_write_text)

        writer_a = threading.Thread(target=atomic_write, args=(path_a, "A"))
        writer_a.start()
        assert entered_write.wait(timeout=2), "writer_a never reached the write"

        writer_b = threading.Thread(target=atomic_write, args=(path_b, "B"))
        writer_b.start()
        writer_b.join(timeout=1)
        assert not writer_b.is_alive(), "writing a different path blocked on path_a's lock"
        assert path_b.read_text() == "B"

        release_write.set()
        writer_a.join(timeout=2)
        assert not writer_a.is_alive()
        assert path_a.read_text() == "A"


class TestAtomicWriteLogging:
    def test_logs_debug_records_for_lock_and_write(
        self, caplog: pytest.LogCaptureFixture, tmp_path: Path
    ) -> None:
        path = tmp_path / "target.json"
        with caplog.at_level(logging.DEBUG, logger="tz_ps_datawarehouse.adapters.outbound._paths"):
            atomic_write(path, "hello")
        messages = [record.message for record in caplog.records]
        assert any("acquired write lock" in m for m in messages)
        assert any("wrote" in m and str(path) in m for m in messages)
