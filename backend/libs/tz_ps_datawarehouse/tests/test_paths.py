"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import logging
import threading
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound import _paths
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    decode_segment,
    encode_segment,
    project_name_from_segment,
    project_segment,
)
from tz_ps_datawarehouse.errors import UndecodableSegmentError, UnstorableNameError

_HELD_WRITE_SECONDS = 30.0
"""Upper bound on how long a deliberately blocked writer stays inside write_text."""

_UNBLOCKED_JOIN_SECONDS = 10.0
"""An unblocked writer must finish well inside this. The gap to
_HELD_WRITE_SECONDS is what makes "did not block" a real assertion, so keep the
two far apart rather than raising this to survive a slow runner.
"""


class TestProjectSegment:
    def test_empty_string_maps_to_the_reserved_segment(self) -> None:
        assert project_segment("") == "!-unassigned"

    def test_a_lowercase_name_passes_through_unchanged(self) -> None:
        assert project_segment("acme") == "acme"

    def test_a_traversal_name_is_escaped_rather_than_refused(self) -> None:
        segment = project_segment("../escape")
        # A leading ".." is only traversal when it is the whole component, and
        # the separator is escaped, so this stays one filename under the root.
        assert "/" not in segment and "\\" not in segment
        assert segment not in {".", ".."}
        assert project_name_from_segment(segment) == "../escape"

    @pytest.mark.parametrize("name", [".", "..", "../..", "/", "//"])
    def test_no_traversal_name_encodes_to_a_traversal_segment(self, name: str) -> None:
        segment = project_segment(name)
        assert segment not in {".", ".."}
        assert "/" not in segment and "\\" not in segment

    def test_the_reserved_segment_is_unreachable_from_a_real_name(self) -> None:
        # Nothing encodes to "!-unassigned" ("!" is only ever followed by a
        # lowercase letter), so no project name can collide with it.
        assert project_segment("!-unassigned") != "!-unassigned"
        assert project_name_from_segment(project_segment("!-unassigned")) == "!-unassigned"


class TestEncodeSegment:
    """The codec is total: every name a NamedModel accepts encodes, so the
    adapter never refuses a name the warehouse Protocol allows.
    """

    @pytest.mark.parametrize("name", ["acme", "my_project", "baseline-2024", "a.b", "acme corp"])
    def test_an_already_safe_name_is_left_alone(self, name: str) -> None:
        assert encode_segment(name) == name

    @pytest.mark.parametrize(
        ("name", "expected"),
        [
            ("Acme", "!acme"),
            ("ACME", "!a!c!m!e"),
            ("2026-07-31T10:00", "2026-07-31!t10%3a00"),
            ("a/b", "a%2fb"),
            ("..", ".%2e"),
            (".", "%2e"),
            ("con", "%63on"),
            ("con.baseline", "%63on.baseline"),
            ("v1.", "v1%2e"),
            ("100%", "100%25"),
            ("a!b", "a%21b"),
            ("na\u00efve", "na%c3%afve"),
        ],
    )
    def test_escapes_what_a_filesystem_would_mangle(self, name: str, expected: str) -> None:
        assert encode_segment(name) == expected

    def test_never_emits_an_uppercase_character(self) -> None:
        # This is what lets "Acme" and "acme" coexist on NTFS/APFS, and why the
        # adapter can use a plain path.exists() rather than a case-exact check.
        encoded = "".join(encode_segment(chr(code)) for code in range(1, 0x300))
        assert not any(character.isupper() for character in encoded)

    def test_distinct_names_encode_distinctly(self) -> None:
        names = [chr(code) for code in range(1, 0x300)] + ["Acme", "acme", "aCme", "con", "CON"]
        assert len({encode_segment(name) for name in names}) == len(names)

    def test_a_name_too_long_to_store_raises(self) -> None:
        with pytest.raises(UnstorableNameError, match="over the 246 allowed"):
            encode_segment("\u9879" * 100)

    def test_the_length_limit_counts_the_encoded_form(self) -> None:
        # A 3-byte character encodes to 9 characters, so far fewer of them fit.
        assert len(encode_segment("a" * 246)) == 246
        with pytest.raises(UnstorableNameError):
            encode_segment("a" * 247)
        assert len(encode_segment("\u9879" * 27)) == 243
        with pytest.raises(UnstorableNameError):
            encode_segment("\u9879" * 28)

    def test_the_longest_accepted_name_survives_a_real_write(self, tmp_path: Path) -> None:
        # The temp file atomic_write goes through is "<segment>.json.tmp", which
        # is longer than the final name \u2014 so encode_segment's limit has to leave
        # room for the temp suffix, not just ".json".
        longest = encode_segment("a" * 246)
        atomic_write(tmp_path / f"{longest}.json", "{}")
        assert (tmp_path / f"{longest}.json").read_text() == "{}"


class TestDecodeSegment:
    @pytest.mark.parametrize(
        "name",
        [
            "acme",
            "Acme",
            "ACME",
            "..",
            ".",
            "con",
            "100%",
            "a!b",
            "na\u00efve",
            "\u9879\u76ee",
            "a/b",
            "v1.",
        ],
    )
    def test_round_trips_a_representative_name(self, name: str) -> None:
        assert decode_segment(encode_segment(name)) == name

    def test_round_trips_every_character_below_the_bmp_boundary(self) -> None:
        for code in range(1, 0x300):
            name = f"a{chr(code)}b"
            assert decode_segment(encode_segment(name)) == name, f"failed at U+{code:04X}"

    def test_round_trips_characters_outside_the_basic_plane(self) -> None:
        for name in ["\U0001f600", "\u9879\u76ee", "\u0416", "\u05d0", "a\U0001f600b"]:
            assert decode_segment(encode_segment(name)) == name

    @pytest.mark.parametrize(
        "segment",
        [
            "100% clean",  # a legacy name; int(" c", 16) would silently give \x0c
            "trailing%",
            "%-1",
            "%zz",
            "%3A",  # uppercase hex: the encoder only ever emits lowercase
            "!",
            "!1",
            "!A",
        ],
    )
    def test_a_segment_this_encoder_could_not_have_written_raises(self, segment: str) -> None:
        # Decoding is the exact inverse of encoding, so a foreign or
        # pre-encoding filename is an error rather than something to guess at.
        with pytest.raises(UndecodableSegmentError, match="malformed escape"):
            decode_segment(segment)

    def test_every_encoded_segment_decodes(self) -> None:
        for code in range(1, 0x300):
            decode_segment(encode_segment(f"a{chr(code)}b"))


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
