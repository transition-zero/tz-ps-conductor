"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import logging
import threading
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound import _paths
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    exists_with_exact_case,
    has_case_insensitive_clash,
    project_segment,
    validate_path_segment,
)

_HELD_WRITE_SECONDS = 30.0
"""Upper bound on how long a deliberately blocked writer stays inside write_text."""

_UNBLOCKED_JOIN_SECONDS = 10.0
"""An unblocked writer must finish well inside this. The gap to
_HELD_WRITE_SECONDS is what makes "did not block" a real assertion, so keep the
two far apart rather than raising this to survive a slow runner.
"""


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

    @pytest.mark.parametrize(
        "value",
        [
            "CON",
            "nul",
            "COM1.json",
            "LPT9",
            "C:relative",
            "name:stream",
            "why?",
            "a*b",
            'say"what"',
            "a<b",
            "a>b",
            "a|b",
            "trailing.",
            "trailing ",
            "null\x00byte",
            "bell\x07",
        ],
    )
    def test_rejects_names_windows_would_resolve_elsewhere(self, value: str) -> None:
        with pytest.raises(ValueError, match="not a valid path segment"):
            validate_path_segment(value, "name")

    @pytest.mark.parametrize("value", ["com", "console", "nulls", "a.b", "Acme", "baseline-2024"])
    def test_still_accepts_ordinary_names(self, value: str) -> None:
        assert validate_path_segment(value, "name") == value


class TestExistsWithExactCase:
    def test_true_for_a_file_stored_under_the_same_name(self, tmp_path: Path) -> None:
        (tmp_path / "acme").mkdir()
        (tmp_path / "acme" / "baseline.json").write_text("{}")
        assert exists_with_exact_case(tmp_path / "acme" / "baseline.json", below=tmp_path)

    def test_false_when_the_file_differs_in_case(self, tmp_path: Path) -> None:
        # On NTFS/APFS a bare path.exists() answers True here.
        (tmp_path / "Baseline.json").write_text("{}")
        assert not exists_with_exact_case(tmp_path / "baseline.json", below=tmp_path)

    def test_false_when_a_parent_segment_differs_in_case(self, tmp_path: Path) -> None:
        (tmp_path / "Acme").mkdir()
        (tmp_path / "Acme" / "baseline.json").write_text("{}")
        assert not exists_with_exact_case(tmp_path / "acme" / "baseline.json", below=tmp_path)

    def test_false_when_nothing_is_stored(self, tmp_path: Path) -> None:
        assert not exists_with_exact_case(tmp_path / "missing.json", below=tmp_path)


class TestHasCaseInsensitiveClash:
    def test_finds_a_sibling_differing_only_in_case(self, tmp_path: Path) -> None:
        (tmp_path / "Acme.json").write_text("{}")
        assert has_case_insensitive_clash(tmp_path / "acme.json")

    def test_the_same_name_is_not_a_clash(self, tmp_path: Path) -> None:
        (tmp_path / "acme.json").write_text("{}")
        assert not has_case_insensitive_clash(tmp_path / "acme.json")

    def test_an_unrelated_sibling_is_not_a_clash(self, tmp_path: Path) -> None:
        (tmp_path / "beta.json").write_text("{}")
        assert not has_case_insensitive_clash(tmp_path / "acme.json")

    def test_no_clash_when_the_parent_directory_is_missing(self, tmp_path: Path) -> None:
        assert not has_case_insensitive_clash(tmp_path / "nested" / "acme.json")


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
            release_write.wait(timeout=_HELD_WRITE_SECONDS)
            return real_write_text(self, data, *args, **kwargs)  # type: ignore[arg-type]

        monkeypatch.setattr(Path, "write_text", blocking_write_text)

        writer = threading.Thread(target=atomic_write, args=(path, "first"))
        writer.start()
        assert entered_write.wait(timeout=_HELD_WRITE_SECONDS), "writer never reached the write"

        assert _paths._lock_for(path).locked()

        release_write.set()
        writer.join(timeout=_HELD_WRITE_SECONDS)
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
                release_write.wait(timeout=_HELD_WRITE_SECONDS)
            return real_write_text(self, data, *args, **kwargs)  # type: ignore[arg-type]

        monkeypatch.setattr(Path, "write_text", blocking_write_text)

        writer_a = threading.Thread(target=atomic_write, args=(path_a, "A"))
        writer_a.start()
        assert entered_write.wait(timeout=_HELD_WRITE_SECONDS), "writer_a never reached the write"

        writer_b = threading.Thread(target=atomic_write, args=(path_b, "B"))
        writer_b.start()
        writer_b.join(timeout=_UNBLOCKED_JOIN_SECONDS)
        assert not writer_b.is_alive(), "writing a different path blocked on path_a's lock"
        assert path_b.read_text() == "B"

        release_write.set()
        writer_a.join(timeout=_HELD_WRITE_SECONDS)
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
