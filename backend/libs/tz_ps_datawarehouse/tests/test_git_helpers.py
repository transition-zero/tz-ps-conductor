"""Tests for the low-level git plumbing helpers shared by the git-backed
warehouse adapters.
"""

from __future__ import annotations

import logging
import subprocess
from datetime import UTC, datetime
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import GitJSONNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    _git.ensure_repo(tmp_path)
    return tmp_path


class TestAssertGitInstalled:
    def test_passes_when_git_is_on_path(self) -> None:
        _git.assert_git_installed()

    def test_raises_when_git_is_missing(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._git.shutil.which", lambda _name: None
        )
        with pytest.raises(GitNotInstalledError):
            _git.assert_git_installed()


class TestEnsureRepo:
    def test_initializes_a_missing_repo(self, tmp_path: Path) -> None:
        assert _git.ensure_repo(tmp_path) is True
        assert (tmp_path / ".git").exists()

    def test_returns_false_for_an_existing_repo(self, repo: Path) -> None:
        assert _git.ensure_repo(repo) is False

    def test_creates_missing_parent_directories(self, tmp_path: Path) -> None:
        nested = tmp_path / "a" / "b"
        _git.ensure_repo(nested)
        assert (nested / ".git").exists()

    def test_allows_long_paths(self, tmp_path: Path) -> None:
        # A ref nests an encoded project and network segment plus a 40-char
        # commit id, which passes 260 characters on names nowhere near the
        # length the models allow. Windows git refuses those without this.
        _git.ensure_repo(tmp_path)
        assert _git._config_value(tmp_path, "core.longpaths") == "true"

    def test_sets_long_paths_on_a_repository_it_did_not_create(self, tmp_path: Path) -> None:
        subprocess.run(["git", "init", "--quiet"], cwd=tmp_path)
        _git.ensure_repo(tmp_path)
        assert _git._config_value(tmp_path, "core.longpaths") == "true"


class TestNoRaiseHelpersLogAtDebug:
    """_config_value() and resolve_ref() bypass run_git()'s
    raise-on-nonzero-exit behaviour (a missing config key / missing ref is
    a normal outcome for them, not an error), but they should still emit
    the same pair of DEBUG lines run_git() emits around every other git
    invocation in this module."""

    def test_config_value_logs_around_the_subprocess_call(
        self, repo: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_git.__name__):
            _git._config_value(repo, "user.name")
        assert any(
            record.levelno == logging.DEBUG and "running git config" in record.message
            for record in caplog.records
        )
        assert any(
            record.levelno == logging.DEBUG and "git config exited" in record.message
            for record in caplog.records
        )

    def test_resolve_ref_logs_around_the_subprocess_call(
        self, repo: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_git.__name__):
            _git.resolve_ref(repo, "refs/tz-ps-warehouse/networks/acme/baseline/current")
        assert any(
            record.levelno == logging.DEBUG and "running git rev-parse" in record.message
            for record in caplog.records
        )
        assert any(
            record.levelno == logging.DEBUG and "git rev-parse exited" in record.message
            for record in caplog.records
        )


class TestResolveCommitIdentity:
    def test_uses_configured_name_and_email_when_both_set(self, repo: Path) -> None:
        subprocess.run(["git", "config", "user.name", "Ada Lovelace"], cwd=repo)
        subprocess.run(["git", "config", "user.email", "ada@example.com"], cwd=repo)
        name, email = _git._resolve_commit_identity(repo)
        assert name == "Ada Lovelace"
        assert email == "ada@example.com"

    def test_falls_back_to_bot_identity_when_name_is_unset(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Isolate from machine's global config by pointing to an empty one
        empty_config = tmp_path / "empty-gitconfig"
        empty_config.write_text("")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty_config))

        subprocess.run(["git", "config", "user.email", "ada@example.com"], cwd=repo)
        name, email = _git._resolve_commit_identity(repo)
        assert name == "TZ PS Composer"
        assert email == "warehouse@transitionzero.org"

    def test_falls_back_to_bot_identity_when_both_are_unset(
        self, tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Isolate from machine's global config by pointing to an empty one
        empty_config = tmp_path / "empty-gitconfig"
        empty_config.write_text("")
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty_config))

        name, email = _git._resolve_commit_identity(repo)
        assert name == "TZ PS Composer"
        assert email == "warehouse@transitionzero.org"

    def test_uses_global_config_when_no_local_config(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Create a global config file in tmp_path
        global_config = tmp_path / "global-gitconfig"
        global_config.write_text("[user]\n    name = Global User\n    email = global@example.com\n")

        # Create a repo in a different temp directory (no local config)
        repo = tmp_path / "repo"
        _git.ensure_repo(repo)

        # Point GIT_CONFIG_GLOBAL to our temp config
        monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(global_config))

        # Verify that resolve_commit_identity picks up the global values
        name, email = _git._resolve_commit_identity(repo)
        assert name == "Global User"
        assert email == "global@example.com"


class TestWriteTree:
    """A version holds a document and, once a series is long enough, parquet files at
    nested paths. Git builds those nested trees itself, given the paths."""

    def test_one_entry_round_trips(self, repo: Path) -> None:
        blob_sha = _git.hash_object(repo, b'{"name": "baseline"}')

        tree_sha = _git.write_tree(repo, {"baseline.json": blob_sha})

        assert _git.read_blob_at_path(repo, tree_sha, "baseline.json") == b'{"name": "baseline"}'

    def test_a_nested_path_needs_no_tree_of_our_own(self, repo: Path) -> None:
        document = _git.hash_object(repo, b"{}")
        partition = _git.hash_object(repo, b"PARQUET")
        nested = "series/component_type=Generator/attribute=p/data_0.parquet"

        tree_sha = _git.write_tree(repo, {"baseline.json": document, nested: partition})

        assert _git.read_blob_at_path(repo, tree_sha, nested) == b"PARQUET"

    def test_every_entry_is_listed(self, repo: Path) -> None:
        first = _git.hash_object(repo, b"one")
        second = _git.hash_object(repo, b"two")

        tree_sha = _git.write_tree(repo, {"a/b.parquet": first, "a/c.parquet": second})

        listed = _git._run_git(["ls-tree", "-r", "--name-only", tree_sha], cwd=repo).decode()
        assert sorted(listed.split()) == ["a/b.parquet", "a/c.parquet"]

    def test_two_versions_sharing_a_partition_share_its_blob(self, repo: Path) -> None:
        """The reason partitions are separate files: an unchanged one is the same blob,
        so git stores it once however many versions reference it."""
        unchanged = _git.hash_object(repo, b"PARQUET")
        first = _git.write_tree(repo, {"series/p_max_pu.parquet": unchanged})
        second = _git.write_tree(
            repo,
            {
                "series/p_max_pu.parquet": unchanged,
                "series/p.parquet": _git.hash_object(repo, b"NEW"),
            },
        )

        assert first != second
        assert _git.read_blob_at_path(
            repo, first, "series/p_max_pu.parquet"
        ) == _git.read_blob_at_path(repo, second, "series/p_max_pu.parquet")

    def test_a_name_git_cannot_carry_is_refused(self, repo: Path) -> None:
        with pytest.raises(ValueError, match="tree entry name"):
            _git.write_tree(repo, {"bad\nname.json": _git.hash_object(repo, b"{}")})


class TestTreeAndCommitPlumbing:
    def test_round_trips_content_through_a_commit(self, repo: Path) -> None:
        blob_sha = _git.hash_object(repo, b'{"name": "baseline"}')
        tree_sha = _git.write_tree(repo, {"baseline.json": blob_sha})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "first version", 1)
        assert _git.read_blob_at_path(repo, commit_sha, "baseline.json") == b'{"name": "baseline"}'

    def test_commit_metadata_round_trips(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")})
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
        tree_sha = _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")})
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

    def test_a_message_with_no_run_trailer_names_no_run(self) -> None:
        assert _git._parse_message("v1\n\nVersion-Number: 1\n").authoring_run_id is None

    def test_a_run_trailer_survives_a_round_trip(self) -> None:
        message = _git._build_message("results", "why", 4, "R1", "succeeded")
        parsed = _git._parse_message(message)
        assert parsed.authoring_run_id == "R1"
        assert (parsed.title, parsed.description, parsed.version_number) == ("results", "why", 4)


class TestRefs:
    def test_update_resolve_and_delete_ref(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "", 1)

        ref = GitJSONNetworkWarehouse.network_current_ref("acme", "baseline")
        assert _git.resolve_ref(repo, ref) is None
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha)])
        assert _git.resolve_ref(repo, ref) == commit_sha
        _git.delete_refs(repo, [ref])
        assert _git.resolve_ref(repo, ref) is None

    def test_list_refs_returns_matching_refs_and_shas(self, repo: Path) -> None:
        tree_sha = _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")})
        commit_sha = _git.commit_tree(repo, tree_sha, None, "v1", "", 1)
        ref = GitJSONNetworkWarehouse.network_version_ref("acme", "baseline", commit_sha)
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha)])

        version_prefix = GitJSONNetworkWarehouse.network_versions_prefix("acme", "baseline")
        refs = _git.list_refs(repo, version_prefix)
        assert refs == [(ref, commit_sha)]


class TestRefTransactions:
    def _commit(self, repo: Path) -> str:
        tree_sha = _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")})
        return _git.commit_tree(repo, tree_sha, None, "v1", "", 1)

    def test_update_refs_writes_every_ref(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        refs = ["refs/tz-ps-warehouse/a", "refs/tz-ps-warehouse/b"]
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN) for ref in refs])

        assert [_git.resolve_ref(repo, ref) for ref in refs] == [commit_sha, commit_sha]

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

        assert _git.resolve_ref(repo, good) is None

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
            _git.write_tree(repo, {"x.json": _git.hash_object(repo, b"{}")}),
            first,
            "v2",
            "",
            2,
        )
        _git.update_refs(repo, [_git.RefUpdate(ref, moved, first)])

        with pytest.raises(GitCommandError):
            _git.update_refs(repo, [_git.RefUpdate(ref, first, first)])

        assert _git.resolve_ref(repo, ref) == moved

    def test_delete_refs_removes_every_ref(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        refs = ["refs/tz-ps-warehouse/a", "refs/tz-ps-warehouse/b"]
        _git.update_refs(repo, [_git.RefUpdate(ref, commit_sha, _git.UNBORN) for ref in refs])

        _git.delete_refs(repo, refs)

        assert [_git.resolve_ref(repo, ref) for ref in refs] == [None, None]

    def test_delete_refs_removes_nothing_when_one_ref_is_rejected(self, repo: Path) -> None:
        commit_sha = self._commit(repo)
        present = "refs/tz-ps-warehouse/present"
        _git.update_refs(repo, [_git.RefUpdate(present, commit_sha, _git.UNBORN)])

        with pytest.raises(GitCommandError):
            _git.delete_refs(repo, [present, "refs/tz-ps-warehouse/bad name"])

        assert _git.resolve_ref(repo, present) == commit_sha

    def test_deleting_an_absent_ref_is_not_an_error(self, repo: Path) -> None:
        # git verifies an old value only when one is given, so a delete of
        # something already gone succeeds - relied on when a delete retries.
        _git.delete_refs(repo, ["refs/tz-ps-warehouse/absent"])


class TestRefPathBuilders:
    def test_network_refs_are_namespaced_by_project_and_name(self) -> None:
        assert (
            GitJSONNetworkWarehouse.network_current_ref("acme", "baseline")
            == "refs/tz-ps-warehouse/networks/acme/baseline/current"
        )
        assert (
            GitJSONNetworkWarehouse.network_version_ref("acme", "baseline", "abc123")
            == "refs/tz-ps-warehouse/networks/acme/baseline/versions/abc123"
        )
        assert (
            GitJSONNetworkWarehouse.network_versions_prefix("acme", "baseline")
            == "refs/tz-ps-warehouse/networks/acme/baseline/versions/"
        )

    def test_project_refs_are_namespaced_by_name(self) -> None:
        assert (
            GitJSONProjectWarehouse.project_current_ref("acme")
            == "refs/tz-ps-warehouse/projects/acme/current"
        )


class TestTheStatusTrailer:
    """A version's status is part of its commit, so it is fixed when the version is
    written and a version can never have it corrected in place."""

    def test_it_survives_a_round_trip(self) -> None:
        message = _git._build_message("results", "", 4, "R1", "infeasible")

        assert _git._parse_message(message).status == "infeasible"

    def test_a_commit_written_before_it_existed_reads_as_not_run(self) -> None:
        # The trailers were positional before, so an older commit carries only two.
        older = "add generators gas\n\nAuthoring-Run: R1\nVersion-Number: 4\n"

        parsed = _git._parse_message(older)

        assert parsed.status == "not_run"
        assert parsed.version_number == 4
        assert parsed.authoring_run_id == "R1"

    def test_the_title_and_description_still_come_back(self) -> None:
        message = _git._build_message("results", "why it ran", 4, None, "succeeded")

        parsed = _git._parse_message(message)

        assert parsed.title == "results"
        assert parsed.description == "why it ran"
        assert parsed.authoring_run_id is None
