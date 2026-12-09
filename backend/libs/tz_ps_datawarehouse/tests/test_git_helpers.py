"""Tests for the low-level git plumbing helpers shared by the git-backed
warehouse adapters.
"""

from __future__ import annotations

import logging
import os
import subprocess
from collections.abc import Iterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from threading import Thread
from unittest.mock import patch

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _git_reader
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import (
    GitObject,
    GitReader,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    _git.create_repository_if_absent(tmp_path)
    return tmp_path


class TestAssertGitInstalled:
    def test_raises_when_git_is_missing(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr("shutil.which", lambda _name: None)
        with pytest.raises(GitNotInstalledError):
            _git.validate_git_installed()


class TestEnsureRepo:
    def test_initializes_a_missing_repo(self, tmp_path: Path) -> None:
        assert _git.create_repository_if_absent(tmp_path) is True
        assert (tmp_path / ".git").exists()

    def test_returns_false_for_an_existing_repo(self, repo: Path) -> None:
        assert _git.create_repository_if_absent(repo) is False

    def test_creates_missing_parent_directories(self, tmp_path: Path) -> None:
        nested = tmp_path / "a" / "b"
        _git.create_repository_if_absent(nested)
        assert (nested / ".git").exists()

    def test_allows_long_paths(self, tmp_path: Path) -> None:
        # A ref nests an encoded project and network segment plus a 40-char
        # commit id, which passes 260 characters on names nowhere near the
        # length the models allow. Windows git refuses those without this.
        _git.create_repository_if_absent(tmp_path)
        assert _git._find_config_value(tmp_path, "core.longpaths") == "true"

    def test_sets_long_paths_on_a_repository_it_did_not_create(self, tmp_path: Path) -> None:
        subprocess.run(["git", "init", "--quiet"], cwd=tmp_path)
        _git.create_repository_if_absent(tmp_path)
        assert _git._find_config_value(tmp_path, "core.longpaths") == "true"

    def test_sets_a_packed_refs_lock_timeout(self, tmp_path: Path) -> None:
        _git.create_repository_if_absent(tmp_path)
        assert _git._find_config_value(tmp_path, "core.packedrefstimeout") == "10000"


class TestNoRaiseHelpersLogAtDebug:
    """_find_config_value() bypasses run_git()'s raise-on-nonzero-exit
    behaviour (a missing config key is a normal outcome for it, not an
    error), but it should still emit the same pair of DEBUG lines run_git()
    emits around every other git invocation in this module."""

    def test_config_value_logs_around_the_subprocess_call(
        self, repo: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_git.__name__):
            _git._find_config_value(repo, "user.name")
        assert any(
            record.levelno == logging.DEBUG and "running git config" in record.message
            for record in caplog.records
        )
        assert any(
            record.levelno == logging.DEBUG and "git config exited" in record.message
            for record in caplog.records
        )

    def test_resolve_ref_logs_around_the_reader_call(
        self, repo: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        reader = _git.build_git_reader(repo)
        try:
            with caplog.at_level(logging.DEBUG, logger=_git_reader.__name__):
                _git.find_ref_sha(
                    repo, "refs/tz-ps-warehouse/networks/acme/baseline/current", reader=reader
                )
        finally:
            reader.stop()
        assert any(
            record.levelno == logging.DEBUG and "asking git cat-file info" in record.message
            for record in caplog.records
        )
        assert any(
            record.levelno == logging.DEBUG
            and "git cat-file info" in record.message
            and "answered" in record.message
            for record in caplog.records
        )


class TestResolveCommitIdentity:
    def test_uses_configured_name_and_email_when_both_set(self, repo: Path) -> None:
        subprocess.run(["git", "config", "user.name", "Ada Lovelace"], cwd=repo)
        subprocess.run(["git", "config", "user.email", "ada@example.com"], cwd=repo)
        name, email = _git._read_commit_identity(repo)
        assert name == "Ada Lovelace"
        assert email == "ada@example.com"

    def test_a_key_set_twice_answers_its_last_value(self, repo: Path) -> None:
        # Arrange
        subprocess.run(["git", "config", "user.name", "Ada Lovelace"], cwd=repo)
        subprocess.run(["git", "config", "user.email", "old@example.com"], cwd=repo)
        subprocess.run(["git", "config", "--add", "user.email", "ada@example.com"], cwd=repo)

        # Act
        identity = _git._read_commit_identity(repo)

        # Assert
        assert identity == ("Ada Lovelace", "ada@example.com")

    def test_falls_back_to_bot_identity_when_name_is_unset(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Isolate from machine's global config by pointing to an empty one
        empty_config = tmp_path / "empty-gitconfig"
        empty_config.write_text("")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty_config))

        subprocess.run(["git", "config", "user.email", "ada@example.com"], cwd=repo)
        name, email = _git._read_commit_identity(repo)
        assert name == "TZ PS Conductor"
        assert email == "warehouse@transitionzero.org"

    def test_falls_back_to_bot_identity_when_name_is_only_spaces(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        empty_config = tmp_path / "empty-gitconfig"
        empty_config.write_text("")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty_config))

        subprocess.run(["git", "config", "user.name", "   "], cwd=repo)
        subprocess.run(["git", "config", "user.email", "ada@example.com"], cwd=repo)
        name, email = _git._read_commit_identity(repo)
        assert name == "TZ PS Conductor"
        assert email == "warehouse@transitionzero.org"

    def test_falls_back_to_bot_identity_when_both_are_unset(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Isolate from machine's global config by pointing to an empty one
        empty_config = tmp_path / "empty-gitconfig"
        empty_config.write_text("")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty_config))

        name, email = _git._read_commit_identity(repo)
        assert name == "TZ PS Conductor"
        assert email == "warehouse@transitionzero.org"

    def test_uses_global_config_when_no_local_config(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Create a global config file in tmp_path
        global_config = tmp_path / "global-gitconfig"
        global_config.write_text("[user]\n    name = Global User\n    email = global@example.com\n")

        # Create a repo in a different temp directory (no local config)
        repo = tmp_path / "repo"
        _git.create_repository_if_absent(repo)

        # Point GIT_CONFIG_GLOBAL to our temp config
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(global_config))

        # Verify that resolve_commit_identity picks up the global values
        name, email = _git._read_commit_identity(repo)
        assert name == "Global User"
        assert email == "global@example.com"


class TestWriteTree:
    """A version holds a document and, once a series is long enough, parquet files at
    nested paths. Git builds those nested trees itself, given the paths."""

    def test_one_entry_round_trips(self, repo: Path) -> None:
        blob_sha = _git.write_object(repo, b'{"name": "baseline"}')

        tree_sha = _git.write_tree(repo, {"baseline.json": blob_sha})

        assert _git.read_blob_at_path(repo, tree_sha, "baseline.json") == b'{"name": "baseline"}'

    def test_a_nested_path_needs_no_tree_of_our_own(self, repo: Path) -> None:
        document = _git.write_object(repo, b"{}")
        partition = _git.write_object(repo, b"PARQUET")
        nested = "series/component_type=Generator/attribute=p/data_0.parquet"

        tree_sha = _git.write_tree(repo, {"baseline.json": document, nested: partition})

        assert _git.read_blob_at_path(repo, tree_sha, nested) == b"PARQUET"

    def test_every_entry_is_listed(self, repo: Path) -> None:
        first = _git.write_object(repo, b"one")
        second = _git.write_object(repo, b"two")

        tree_sha = _git.write_tree(repo, {"a/b.parquet": first, "a/c.parquet": second})

        listed = _git._run_git(["ls-tree", "-r", "--name-only", tree_sha], cwd=repo).decode()
        assert sorted(listed.split()) == ["a/b.parquet", "a/c.parquet"]

    @pytest.mark.parametrize("character", ["\n", "\0"])
    def test_a_name_git_cannot_carry_is_refused(self, repo: Path, character: str) -> None:
        with pytest.raises(ValueError, match="tree entry name"):
            _git.write_tree(repo, {f"bad{character}name.json": _git.write_object(repo, b"{}")})


class TestTreeAndCommitPlumbing:
    def test_round_trips_content_through_a_commit(self, repo: Path) -> None:
        blob_sha = _git.write_object(repo, b'{"name": "baseline"}')
        tree_sha = _git.write_tree(repo, {"baseline.json": blob_sha})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "first version", 1)
        assert _git.read_blob_at_path(repo, commit_sha, "baseline.json") == b'{"name": "baseline"}'

    def test_commit_metadata_round_trips(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")})
        parent_sha = _git.commit_tree(repo, tree_sha, None, "v1", "", 1)
        child_sha = _git.commit_tree(repo, tree_sha, parent_sha, "v2", "second", 2)

        parent_meta = _git.read_commit_metadata(repo, parent_sha)
        assert parent_meta.title == "v1"
        assert parent_meta.description == ""
        assert parent_meta.version_number == 1
        assert parent_meta.parent_sha is None

        child_meta = _git.read_commit_metadata(repo, child_sha)
        assert child_meta.title == "v2"
        assert child_meta.description == "second"
        assert child_meta.version_number == 2
        assert child_meta.parent_sha == parent_sha

    def test_author_date_is_honoured_when_given(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")})
        stamp = datetime(2020, 1, 2, 3, 4, 5, tzinfo=UTC)
        commit_sha = _git._commit_tree(repo, tree_sha, None, "v1", "", 1, author_date=stamp)
        meta = _git.read_commit_metadata(repo, commit_sha)
        assert meta.created_at == stamp


class TestParseMessage:
    """_build_message() always emits at least a title line and a blank
    separator before the Version-Number trailer, so read_commit_metadata()
    never sees a message with no body lines in practice via the normal
    commit_tree() path. _parse_message() guards against one anyway (a
    message that is nothing but the trailer) - test that defensively,
    directly against the private parser, rather than only through
    commit_tree()'s narrower range of inputs."""

    def test_returns_empty_title_and_description_for_a_trailer_only_message(self) -> None:
        parsed = _git._parse_message("Version-Number: 5\n")
        assert (parsed.title, parsed.description, parsed.version_number) == ("", "", 5)


class TestRefs:
    def test_update_resolve_and_delete_ref(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "", 1)

        ref = GitJsonNetworkWarehouse.build_network_current_ref("acme", "baseline")
        assert _git.find_ref_sha(repo, ref) is None
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha)])
        assert _git.find_ref_sha(repo, ref) == commit_sha
        _git.delete_refs(repo, [ref])
        assert _git.find_ref_sha(repo, ref) is None

    def test_list_refs_returns_matching_refs_and_shas(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "", 1)
        ref = GitJsonNetworkWarehouse.build_network_version_ref("acme", "baseline", commit_sha)
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha)])

        version_prefix = GitJsonNetworkWarehouse.build_network_versions_prefix("acme", "baseline")
        refs = _git.list_refs(repo, version_prefix)
        assert refs == [(ref, commit_sha)]

    def test_an_invalid_utf8_publish_marker_is_treated_as_unreadable(self, repo: Path) -> None:
        marker = "refs/tz-ps-warehouse/networks/acme/baseline/mirror"
        _git.update_refs(repo, [_git.RefUpdate(marker, _git.write_object(repo, b"\xff"))])

        assert not _git.is_mirror_unchanged_since_publish(repo, marker, 1)


class TestRefTransactions:
    def _commit(self, repo: Path) -> str:
        tree_sha = _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")})
        return _git.commit_tree(repo, tree_sha, None, "v1", "", 1)

    def test_update_refs_writes_every_ref(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        refs = ["refs/tz-ps-warehouse/a", "refs/tz-ps-warehouse/b"]
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN) for ref in refs])

        assert [_git.find_ref_sha(repo, ref) for ref in refs] == [commit_sha, commit_sha]

    def test_update_refs_writes_nothing_when_one_ref_is_rejected(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        good = "refs/tz-ps-warehouse/good"
        with pytest.raises(GitCommandError):
            _git.update_refs(
                repo,
                [
                    _git.RefUpdate(good, commit_sha, _git.UNBORN),
                    _git.RefUpdate("refs/tz-ps-warehouse/bad name", commit_sha, _git.UNBORN),
                ],
            )

        assert _git.find_ref_sha(repo, good) is None

    def test_update_refs_refuses_a_ref_that_already_exists(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        ref = "refs/tz-ps-warehouse/taken"
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN)])

        with pytest.raises(GitCommandError):
            _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN)])

    def test_update_refs_refuses_a_ref_that_moved(self, repo: Path) -> None:
        # The old-value guard: without it, the second write silently discards the first.
        first = self._commit(repo)
        ref = "refs/tz-ps-warehouse/tip"
        _git.update_refs(repo, [_git.RefUpdate(ref, first, _git.UNBORN)])
        moved = _git.commit_tree(
            repo,
            _git.write_tree(repo, {"x.json": _git.write_object(repo, b"{}")}),
            first,
            "v2",
            "",
            2,
        )
        _git.update_refs(repo, [_git.RefUpdate(ref, moved, first)])

        with pytest.raises(GitCommandError):
            _git.update_refs(repo, [_git.RefUpdate(ref, first, first)])

        assert _git.find_ref_sha(repo, ref) == moved

    def test_delete_refs_removes_every_ref(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        refs = ["refs/tz-ps-warehouse/a", "refs/tz-ps-warehouse/b"]
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN) for ref in refs])

        _git.delete_refs(repo, refs)

        assert [_git.find_ref_sha(repo, ref) for ref in refs] == [None, None]

    def test_delete_refs_removes_nothing_when_one_ref_is_rejected(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        present = "refs/tz-ps-warehouse/present"
        _git.update_refs(repo, [_git.RefUpdate(present, commit_sha, _git.UNBORN)])

        with pytest.raises(GitCommandError):
            _git.delete_refs(repo, [present, "refs/tz-ps-warehouse/bad name"])

        assert _git.find_ref_sha(repo, present) == commit_sha

    def test_deleting_an_absent_ref_is_not_an_error(self, repo: Path) -> None:
        # git verifies an old value only when one is given, so a delete of
        # something already gone succeeds - relied on when a delete retries.
        _git.delete_refs(repo, ["refs/tz-ps-warehouse/absent"])


class TestTheStatusTrailer:
    """A commit written before the status trailer existed carries no status, and the
    parser has to answer for it."""

    def test_a_commit_written_before_it_existed_reads_as_not_run(self) -> None:
        # The trailers were positional before, so an older commit carries only two.
        older = "add generators gas\n\nAuthoring-Run: R1\nVersion-Number: 4\n"

        parsed = _git._parse_message(older)

        assert parsed.status == "not_run"
        assert parsed.version_number == 4
        assert parsed.authoring_run_id == "R1"


def test_series_extracted_to_leaves_out_a_partition_no_caller_wants(tmp_path: Path) -> None:
    # A parent's output partitions are gone from the merged document, so extracting them
    # costs a full disk copy for a dataset the write then leaves out again.
    from tz_ps_datawarehouse.adapters.outbound._series_codec import parse_partition_pair

    assert parse_partition_pair("component_type=Generator/attribute=p/part-0.parquet") == (
        "Generator",
        "p",
    )
    assert parse_partition_pair("part-0.parquet") == ("", "")


def test_a_partition_pair_reads_a_percent_encoded_value_as_its_name() -> None:
    from tz_ps_datawarehouse.adapters.outbound._series_codec import parse_partition_pair

    assert parse_partition_pair(
        "component_type=generator/attribute=p%20max%2Fpu/data_0.parquet"
    ) == ("generator", "p max/pu")


class TestCachedDocumentsStayWithinTheirByteBudget:
    @pytest.fixture()
    def small_budget(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(_git, "_CACHED_DOCUMENT_BYTES", 300)
        monkeypatch.setattr(_git, "_LARGEST_CACHED_DOCUMENT", 150)

    @staticmethod
    def _commit_document(repo: Path, content: bytes) -> str:
        tree_sha = _git.write_tree(repo, {"doc.json": _git.write_object(repo, content)})
        return _git.commit_tree(repo, tree_sha, None, "v1", "", 1)

    @pytest.fixture()
    def reader(self, repo: Path) -> Iterator[GitReader]:
        held = _git.build_git_reader(repo)
        yield held
        held.stop()

    @staticmethod
    def _git_calls_reading(
        monkeypatch: pytest.MonkeyPatch, reads: _git.CachedReads, commit_sha: str
    ) -> tuple[int, bytes]:
        calls = 0
        assert reads.reader is not None
        real_read = reads.reader.read_object

        def counting_read(revision: str) -> GitObject | None:
            nonlocal calls
            calls += 1
            return real_read(revision)

        with monkeypatch.context() as patch:
            patch.setattr(reads.reader, "read_object", counting_read)
            content = reads.read_blob_at_path(commit_sha, "doc.json")
        return calls, content

    @pytest.mark.usefixtures("small_budget")
    def test_reading_past_the_budget_lets_the_least_recent_documents_go(
        self, repo: Path, reader: GitReader, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        commits = [self._commit_document(repo, bytes([65 + index]) * 100) for index in range(5)]
        reads = _git.CachedReads(repo, reader=reader)

        # Act
        for commit_sha in commits:
            reads.read_blob_at_path(commit_sha, "doc.json")

        # Assert
        assert [self._git_calls_reading(monkeypatch, reads, sha)[0] for sha in commits[2:]] == [
            0,
            0,
            0,
        ]
        assert self._git_calls_reading(monkeypatch, reads, commits[0]) == (1, b"A" * 100)

    @pytest.mark.usefixtures("small_budget")
    def test_a_document_over_the_largest_cached_size_is_read_from_git_every_time(
        self, repo: Path, reader: GitReader, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        commit_sha = self._commit_document(repo, b"Z" * 200)
        reads = _git.CachedReads(repo, reader=reader)

        # Act
        first = self._git_calls_reading(monkeypatch, reads, commit_sha)
        second = self._git_calls_reading(monkeypatch, reads, commit_sha)

        # Assert
        assert first == second == (1, b"Z" * 200)


class TestExtractingManyBlobsAtOnce:
    """One ``cat-file --batch`` process writes every file a read wants, because starting
    a git process for each one costs about 14 ms."""

    @staticmethod
    def _build_commit(repo: Path, contents: dict[str, bytes]) -> str:
        entries = {name: _git.write_object(repo, data) for name, data in contents.items()}
        return _git.commit_tree(repo, _git.write_tree(repo, entries), None, "t", "", 1)

    def test_each_blob_lands_in_its_own_file(self, repo: Path, tmp_path: Path) -> None:
        contents = {f"series/part-{number}.parquet": bytes([number]) * 100 for number in range(5)}
        commit_sha = self._build_commit(repo, contents)
        scratch = tmp_path / "out"

        _git.extract_blobs(repo, commit_sha, {name: scratch / name for name in contents})

        assert {name: (scratch / name).read_bytes() for name in contents} == contents

    def test_a_blob_holding_a_newline_keeps_its_bytes(self, repo: Path, tmp_path: Path) -> None:
        """``--batch`` ends each blob with a newline of its own, so a blob ending in one
        would read short if the reader looked for the end rather than counting."""
        contents = {"a.bin": b"one\ntwo\n", "b.bin": b"\n\n\n"}
        commit_sha = self._build_commit(repo, contents)
        scratch = tmp_path / "out"

        _git.extract_blobs(repo, commit_sha, {name: scratch / name for name in contents})

        assert {name: (scratch / name).read_bytes() for name in contents} == contents

    def test_a_blob_larger_than_one_read_block_arrives_whole(
        self, repo: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(_git, "_BATCH_CHUNK_BYTES", 8)
        contents = {"big.bin": bytes(range(256)) * 40}
        commit_sha = self._build_commit(repo, contents)
        scratch = tmp_path / "out"

        _git.extract_blobs(repo, commit_sha, {"big.bin": scratch / "big.bin"})

        assert (scratch / "big.bin").read_bytes() == contents["big.bin"]

    def test_nothing_to_extract_starts_no_process(
        self, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def _refuse(*args: object, **kwargs: object) -> None:
            raise AssertionError("extract_blobs started a process for no entry")

        monkeypatch.setattr(subprocess, "Popen", _refuse)

        _git.extract_blobs(repo, "0" * 40, {})

    def test_a_failed_read_reports_what_git_wrote(self, tmp_path: Path) -> None:
        """git fails before it answers, and its own words are the only sign of why."""
        outside = tmp_path / "no-repository"
        outside.mkdir()

        with pytest.raises(GitCommandError) as failure:
            _git.extract_blobs(outside, "0" * 40, {"a.bin": tmp_path / "a.bin"})

        assert "not a git repository" in str(failure.value)

    def test_an_entry_the_commit_does_not_hold_is_reported(
        self, repo: Path, tmp_path: Path
    ) -> None:
        commit_sha = self._build_commit(repo, {"a.bin": b"one"})

        with pytest.raises(GitCommandError):
            _git.extract_blobs(repo, commit_sha, {"ghost.bin": tmp_path / "ghost.bin"})

    @staticmethod
    def _extract_in_a_thread(
        repo: Path, commit_sha: str, destinations: dict[str, Path]
    ) -> list[BaseException]:
        """``extract_blobs`` on a worker, so a test fails rather than hangs. It answers
        what the call raised, which is empty when the call returned."""
        raised: list[BaseException] = []

        def _extract() -> None:
            try:
                _git.extract_blobs(repo, commit_sha, destinations)
            except BaseException as error:  # noqa: BLE001
                raised.append(error)

        worker = Thread(target=_extract, daemon=True)
        worker.start()
        worker.join(60)
        assert not worker.is_alive(), "extract_blobs did not return"
        return raised

    def test_a_missing_entry_among_many_is_reported_rather_than_blocking(
        self, repo: Path, tmp_path: Path
    ) -> None:
        """The request is larger than the pipe buffer, so git stops reading it while this
        process reads the answers. A failed read must kill git, or the writer thread waits
        for ever on a pipe that nothing drains."""
        blob_sha = _git.write_object(repo, b"x" * 100)
        entries = {f"part-{number}.bin": blob_sha for number in range(6_000)}
        commit_sha = _git.commit_tree(repo, _git.write_tree(repo, entries), None, "t", "", 1)
        destinations = {"ghost.bin": tmp_path / "ghost.bin"}
        destinations.update({name: tmp_path / name for name in entries})

        raised = self._extract_in_a_thread(repo, commit_sha, destinations)

        assert isinstance(raised[0], GitCommandError)


class TestWriteObjectsFromFiles:
    def test_it_answers_one_hash_for_each_path_in_the_order_given(
        self, repo: Path, tmp_path: Path
    ) -> None:
        # Arrange
        # More paths than one process takes, so the answers come back from several.
        files = []
        for index in range(_git.HASH_PROCESS_CAP * 8):
            path = tmp_path / "files" / f"part-{index}.bin"
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(f"part {index}".encode())
            files.append(path)

        # Act
        hashes = _git.write_objects_from_files(repo, files)

        # Assert
        assert hashes == [_git.write_object(repo, path.read_bytes()) for path in files]

    def test_many_paths_are_shared_over_the_processes_asked_for(self) -> None:
        # Arrange
        sizes = [100] * 100

        # Act
        chunks = _git._build_hash_chunks(sizes, 5)

        # Assert
        assert len(chunks) == 5
        assert sorted(position for chunk in chunks for position in chunk) == list(range(100))

    def test_a_few_paths_go_to_one_process(self) -> None:
        # Arrange
        sizes = [100] * 4

        # Act
        chunks = _git._build_hash_chunks(sizes, 4)

        # Assert
        assert chunks == [[0, 1, 2, 3]]

    def test_the_bytes_are_shared_rather_than_the_count_of_paths(self) -> None:
        # Arrange
        # One attribute's files sit together and carry the bytes, as a version's
        # partitions do.
        sizes = [1_000_000] * 8 + [10] * 8

        # Act
        chunks = _git._build_hash_chunks(sizes, 2)

        # Assert
        assert [sum(sizes[position] for position in chunk) for chunk in chunks] == [
            4_000_040,
            4_000_040,
        ]

    def test_each_hash_goes_back_to_the_place_its_path_holds(
        self, repo: Path, tmp_path: Path
    ) -> None:
        # Arrange
        # The first file carries the bytes, so it goes to a process of its own and its
        # hash is answered out of the order the work ran in.
        files = []
        for index in range(16):
            path = tmp_path / "files" / f"part-{index}.bin"
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(f"part {index} ".encode() * (10_000 if index == 0 else 1))
            files.append(path)

        # Act
        hashes = _git.write_objects_from_files(repo, files, 2)

        # Assert
        assert hashes == [_git.write_object(repo, path.read_bytes()) for path in files]

    def test_the_count_asked_for_is_the_one_the_paths_are_shared_over(
        self, repo: Path, tmp_path: Path
    ) -> None:
        # Arrange
        files = []
        for index in range(24):
            path = tmp_path / "files" / f"part-{index}.bin"
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(f"part {index}".encode())
            files.append(path)
        listings: list[int] = []
        original = _git._write_objects_in_one_process

        def record(root: Path, paths: Sequence[Path]) -> list[str]:
            listings.append(len(paths))
            return original(root, paths)

        # Act
        # Four CPUs share 24 paths over three processes, so a count of two can only come
        # from the override. A machine of two CPUs would otherwise answer two by itself.
        with (
            patch.object(os, "process_cpu_count", return_value=4),
            patch.object(_git, "_write_objects_in_one_process", record),
        ):
            hashes = _git.write_objects_from_files(repo, files, 2)

        # Assert
        assert len(listings) == 2
        assert hashes == [_git.write_object(repo, path.read_bytes()) for path in files]


class TestCalculateDefaultHashProcessCount:
    def test_it_takes_one_process_for_each_cpu_this_process_may_use(self) -> None:
        # Act
        with patch.object(os, "process_cpu_count", return_value=2):
            count = _git.calculate_default_hash_process_count()

        # Assert
        assert count == 2

    def test_it_takes_no_more_than_the_cap_on_a_machine_of_many_cores(self) -> None:
        # Act
        with patch.object(os, "process_cpu_count", return_value=64):
            count = _git.calculate_default_hash_process_count()

        # Assert
        assert count == _git.HASH_PROCESS_CAP

    def test_it_takes_one_process_where_the_cpu_count_is_unknown(self) -> None:
        # Act
        with patch.object(os, "process_cpu_count", return_value=None):
            count = _git.calculate_default_hash_process_count()

        # Assert
        assert count == 1
