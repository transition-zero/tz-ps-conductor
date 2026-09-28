from __future__ import annotations

from tz_ps_datawarehouse import (
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.errors import GitCommandError, GitNotInstalledError
from tz_ps_models import NetworkKey, VersionId

_KEY = NetworkKey(project="acme", name="baseline")


class TestNetworkNotFoundError:
    def test_message_names_the_key(self) -> None:
        err = NetworkNotFoundError(_KEY)
        assert "acme" in str(err)
        assert "baseline" in str(err)

    def test_stashes_key(self) -> None:
        err = NetworkNotFoundError(_KEY)
        assert err.key == _KEY

    def test_is_a_key_error(self) -> None:
        assert isinstance(NetworkNotFoundError(_KEY), KeyError)


class TestNetworkAlreadyExistsError:
    def test_message_names_the_key(self) -> None:
        err = NetworkAlreadyExistsError(_KEY)
        assert "acme" in str(err)
        assert "baseline" in str(err)

    def test_stashes_key(self) -> None:
        err = NetworkAlreadyExistsError(_KEY)
        assert err.key == _KEY

    def test_is_a_key_error(self) -> None:
        assert isinstance(NetworkAlreadyExistsError(_KEY), KeyError)


class TestVersionNotFoundError:
    def test_message_names_the_key_and_version(self) -> None:
        err = VersionNotFoundError(_KEY, VersionId("v9"))
        assert "acme" in str(err)
        assert "baseline" in str(err)
        assert "v9" in str(err)

    def test_stashes_key_and_version(self) -> None:
        err = VersionNotFoundError(_KEY, VersionId("v9"))
        assert err.key == _KEY
        assert err.version_id == VersionId("v9")

    def test_is_a_key_error(self) -> None:
        assert isinstance(VersionNotFoundError(_KEY, VersionId("v9")), KeyError)


class TestProjectNotFoundError:
    def test_message_names_the_project(self) -> None:
        err = ProjectNotFoundError("acme")
        assert "acme" in str(err)

    def test_stashes_name(self) -> None:
        err = ProjectNotFoundError("acme")
        assert err.name == "acme"

    def test_is_a_key_error(self) -> None:
        assert isinstance(ProjectNotFoundError("acme"), KeyError)


class TestProjectAlreadyExistsError:
    def test_message_names_the_project(self) -> None:
        err = ProjectAlreadyExistsError("acme")
        assert "acme" in str(err)

    def test_stashes_name(self) -> None:
        err = ProjectAlreadyExistsError("acme")
        assert err.name == "acme"

    def test_is_a_key_error(self) -> None:
        assert isinstance(ProjectAlreadyExistsError("acme"), KeyError)


class TestProjectHasNetworksError:
    def test_message_names_the_project_and_count(self) -> None:
        err = ProjectHasNetworksError("acme", 3)
        assert "acme" in str(err)
        assert "3" in str(err)

    def test_stashes_name_and_count(self) -> None:
        err = ProjectHasNetworksError("acme", 3)
        assert err.name == "acme"
        assert err.network_count == 3

    def test_is_not_a_key_error(self) -> None:
        assert not isinstance(ProjectHasNetworksError("acme", 3), KeyError)

    def test_is_a_runtime_error(self) -> None:
        assert isinstance(ProjectHasNetworksError("acme", 3), RuntimeError)


class TestGitNotInstalledError:
    def test_message_mentions_git(self) -> None:
        error = GitNotInstalledError()
        assert "git" in str(error).lower()

    def test_message_requires_reconciliation_before_switching(self) -> None:
        message = str(GitNotInstalledError()).lower()

        assert "construct the git warehouse once" in message
        assert "reconciliation and backfill complete" in message
        assert "already reconciled" in message


class TestGitCommandError:
    def test_message_includes_the_command_and_returncode(self) -> None:
        error = GitCommandError(
            ["git", "cat-file", "-p", "abc123"], 128, "fatal: not a valid object"
        )
        assert "cat-file" in str(error)
        assert "128" in str(error)
        assert error.command == ["git", "cat-file", "-p", "abc123"]
        assert error.returncode == 128
        assert error.stderr == "fatal: not a valid object"


def test_an_idempotency_conflict_is_a_state_precondition_not_a_key_miss() -> None:
    error = IdempotencyConflictError("retry-me")
    assert isinstance(error, RuntimeError)
    assert not isinstance(error, KeyError)


def test_an_empty_idempotency_key_error_stays_catchable_as_a_value_error() -> None:
    assert isinstance(EmptyIdempotencyKeyError(), ValueError)


class TestReservedProjectError:
    def test_it_names_the_project(self) -> None:
        # Act
        error = ReservedProjectError("")

        # Assert
        assert error.name == ""
        assert "reserved" in str(error)

    def test_it_is_a_refusal_not_a_missing_key(self) -> None:
        # Act
        error = ReservedProjectError("")

        # Assert
        assert isinstance(error, RuntimeError)
        assert not isinstance(error, KeyError)
