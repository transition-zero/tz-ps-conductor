"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import logging
import threading
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound import _paths
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    encode_segment,
    project_segment,
)

_HELD_WRITE_SECONDS = 30.0
"""Upper bound on how long a deliberately blocked writer stays inside write_text."""

_UNBLOCKED_JOIN_SECONDS = 10.0
"""An unblocked writer must finish well inside this. The gap to
_HELD_WRITE_SECONDS is what makes "did not block" a real assertion, so keep the
two far apart rather than raising this to survive a slow runner.
"""

_BLOCKED_SECONDS = 0.2
"""How long a blocked writer is given to prove it is blocked. Short on purpose: this
one has to expire on every run, so a generous value would only slow the suite."""


def _take_the_lock(path: Path, got_in: threading.Event) -> None:
    with _paths.record_lock(path):
        got_in.set()


class TestProjectSegment:
    def test_empty_string_maps_to_the_reserved_segment(self) -> None:
        assert project_segment("") == "_unassigned"

    @pytest.mark.parametrize("name", [".", "..", "../..", "/", "//"])
    def test_no_traversal_name_encodes_to_a_traversal_segment(self, name: str) -> None:
        segment = project_segment(name)
        assert segment not in {".", ".."}
        assert "/" not in segment and "\\" not in segment

    def test_a_traversal_name_is_slugged_rather_than_refused(self) -> None:
        segment = project_segment("../escape")
        assert "/" not in segment and "\\" not in segment
        assert segment not in {".", ".."}

    def test_the_reserved_segment_is_unreachable_from_a_real_name(self) -> None:
        # Every encoded segment ends "-<12 hex>", which "_unassigned" does not.
        assert project_segment("_unassigned") != "_unassigned"


class TestEncodeSegment:
    """Total and one-way: every name encodes, and the digest is
    collision-resistant, keeping distinct names apart even when their slugs
    are identical.
    """

    @pytest.mark.parametrize(
        ("name", "slug"),
        [
            ("acme", "acme"),
            ("Acme", "acme"),
            ("ACME", "acme"),
            ("my_project", "my_project"),
            ("baseline-2024", "baseline-2024"),
            ("2026-07-31T10:00", "2026-07-31t10_00"),
            ("a/b", "a_b"),
            ("a:b", "a_b"),
            ("con", "con"),
            ("acme corp", "acme_corp"),
            ("na\u00efve", "na_ve"),
            ("..", "__"),
            ("con.baseline", "con_baseline"),
        ],
    )
    def test_slugs_the_name_and_appends_a_digest(self, name: str, slug: str) -> None:
        segment = encode_segment(name)
        assert segment.startswith(f"{slug}-")
        assert len(segment) == len(slug) + 13

    def test_names_sharing_a_slug_still_get_separate_segments(self) -> None:
        assert len({encode_segment(name) for name in ("a:b", "a_b", "a/b")}) == 3

    def test_the_same_name_always_encodes_the_same_way(self) -> None:
        assert encode_segment("acme") == encode_segment("acme")

    def test_never_emits_an_uppercase_character(self) -> None:
        # Lets "Acme" and "acme" coexist on NTFS/APFS: same slug, different digest.
        encoded = "".join(encode_segment(chr(code)) for code in range(1, 0x300))
        assert not any(character.isupper() for character in encoded)

    def test_distinct_names_encode_distinctly(self) -> None:
        names = [chr(code) for code in range(1, 0x300)] + ["Acme", "acme", "con", "CON"]
        assert len({encode_segment(name) for name in names}) == len(names)

    @pytest.mark.parametrize(
        "name",
        [
            ".",
            "..",
            "con",
            "aux",
            "com1",
            "v1.",
            "trailing ",
            "con.baseline",
            "nul.x",
            "com1.a",
        ],
    )
    def test_the_digest_defuses_every_filesystem_special_case(self, name: str) -> None:
        # The segment always ends "-<hex>", so it is never "."/".." , never ends
        # in a dot or space, and never matches a Windows device name.
        segment = encode_segment(name)
        assert segment not in {".", ".."}
        assert not segment.endswith((".", " "))
        # Win32 resolves a device from the text before the FIRST dot of the
        # whole filename, so the ".json" the callers add has to be included.
        assert f"{segment}.json".split(".")[0] not in {"con", "aux", "com1", "prn", "nul"}

    def test_every_name_a_model_can_serialize_is_accepted(self) -> None:
        for name in ["\u9879" * 500, "\x00", "?" * 300, "a" * 1000]:
            assert encode_segment(name)

    def test_a_long_name_stays_within_the_component_limit(self) -> None:
        # ".json.lock" is the longest suffix any caller adds; 255 is NAME_MAX.
        assert len(encode_segment("a" * 1000)) + len(".json.lock") <= 255

    def test_the_longest_accepted_name_survives_a_real_write(self, tmp_path: Path) -> None:
        # A write goes through "<segment>.json.tmp" and "<segment>.json.lock", both
        # longer than the record file \u2014 the limit has to leave room for the longer.
        longest = encode_segment("a" * 1000)
        atomic_write(tmp_path / f"{longest}.json", "{}")
        assert (tmp_path / f"{longest}.json").read_text() == "{}"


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

        # An RLock has no locked(), so a second thread trying to take it is the test:
        # it must not get in while the first writer holds it.
        second_writer_got_in = threading.Event()
        second = threading.Thread(target=_take_the_lock, args=(path, second_writer_got_in))
        second.start()
        assert not second_writer_got_in.wait(timeout=_BLOCKED_SECONDS)

        release_write.set()
        writer.join(timeout=_HELD_WRITE_SECONDS)
        assert not writer.is_alive()
        assert second_writer_got_in.wait(timeout=_HELD_WRITE_SECONDS)
        second.join(timeout=_HELD_WRITE_SECONDS)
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


_SHORT_RETRY_SECONDS = 0.05
"""The retry window for the test that has to give up. The real one is seconds long,
and this test has to reach the raise on every run."""

_EVERY_ATTEMPT = 1_000_000
"""More refusals than any retry window allows, so the rename never lands."""


class TestAReplaceWindowsRefuses:
    """Windows refuses a rename while any handle is open on either file, and a virus
    scanner opens a file it has just seen written."""

    def test_a_refusal_that_clears_is_waited_out(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        path = tmp_path / "target.json"
        attempts = _refuse_the_next_replaces(monkeypatch, 1)

        atomic_write(path, "hello")

        assert path.read_text() == "hello"
        assert attempts == [2]

    def test_a_refusal_that_outlasts_the_deadline_is_raised(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setattr(_paths, "_REPLACE_RETRY_SECONDS", _SHORT_RETRY_SECONDS)
        _refuse_the_next_replaces(monkeypatch, _EVERY_ATTEMPT)

        with pytest.raises(PermissionError):
            atomic_write(tmp_path / "target.json", "hello")


def _refuse_the_next_replaces(monkeypatch: pytest.MonkeyPatch, count: int) -> list[int]:
    """Refuse the first ``count`` renames the way Windows does, then let one through.
    The returned single-element list counts every attempt.
    """
    attempts = [0]
    real_replace = Path.replace

    def refusing_replace(self: Path, target: Path) -> Path:
        attempts[0] += 1
        if attempts[0] <= count:
            raise PermissionError(13, "Access is denied")
        return real_replace(self, target)

    monkeypatch.setattr(Path, "replace", refusing_replace)
    return attempts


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
