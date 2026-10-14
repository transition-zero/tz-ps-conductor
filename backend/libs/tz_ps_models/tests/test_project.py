"""Tests for the ProjectModel value type."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ProjectModel, ProjectRecord, validate_project_name


def _project(**overrides: Any) -> ProjectModel:
    defaults: dict[str, Any] = {"name": "acme"}
    return ProjectModel(**{**defaults, **overrides})


class TestProjectModel:
    def test_defaults_description_to_empty_string(self) -> None:
        project = _project()
        assert project.description == ""

    def test_round_trips_fields(self) -> None:
        project = _project(description="A test project")
        assert project.name == "acme"
        assert project.description == "A test project"

    def test_is_frozen(self) -> None:
        project = _project()
        with pytest.raises(ValidationError):
            project.description = "changed"

    def test_extra_field_rejected(self) -> None:
        with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
            _project(unexpected="field")

    def test_missing_required_field_rejected(self) -> None:
        with pytest.raises(ValidationError):
            ProjectModel()  # type: ignore[call-arg]

    def test_allows_empty_name_as_the_reserved_unassigned_project(self) -> None:
        project = _project(name="")
        assert project.name == ""

    def test_rejects_the_reserved_token_as_a_name(self) -> None:
        # Act / Assert
        with pytest.raises(ValidationError):
            _project(name="_unassigned")

    def test_rejects_whitespace_only_name(self) -> None:
        with pytest.raises(ValidationError, match="name must be non-empty"):
            _project(name="   ")

    def test_rejects_name_with_leading_or_trailing_whitespace(self) -> None:
        with pytest.raises(ValidationError, match="leading/trailing whitespace"):
            _project(name=" acme ")

    @pytest.mark.parametrize("name", ["north/south", "why?", "hash#tag"])
    def test_rejects_a_name_no_url_path_can_carry(self, name: str) -> None:
        with pytest.raises(ValidationError, match="may not contain"):
            _project(name=name)

    def test_rejects_a_name_holding_a_control_character(self) -> None:
        with pytest.raises(ValidationError, match="control character"):
            _project(name="acme\r\nX-Injected: 1")

    @pytest.mark.parametrize("name", [".", ".."])
    def test_rejects_a_name_that_reads_as_a_relative_path(self, name: str) -> None:
        with pytest.raises(ValidationError, match="relative path"):
            _project(name=name)

    def test_accepts_a_name_a_path_can_carry_once_encoded(self) -> None:
        assert _project(name="north south%1").name == "north south%1"


class TestValidateProjectName:
    @pytest.mark.parametrize("name", ["", "acme"])
    def test_answers_a_name_a_project_may_carry(self, name: str) -> None:
        assert validate_project_name(name) == name

    @pytest.mark.parametrize("name", ["_unassigned", "north/south", " acme"])
    def test_refuses_a_name_no_project_may_carry(self, name: str) -> None:
        with pytest.raises(ValueError):
            validate_project_name(name)


class TestProjectRecord:
    def test_carries_the_project_and_both_stamps(self) -> None:
        # Arrange
        created_at = datetime(2026, 9, 21, 9, 14, tzinfo=UTC)
        updated_at = datetime(2026, 9, 21, 11, 2, tzinfo=UTC)

        # Act
        record = ProjectRecord(
            project=_project(description="2030 pathways"),
            created_at=created_at,
            updated_at=updated_at,
        )

        # Assert
        assert record.project == _project(description="2030 pathways")
        assert record.created_at == created_at
        assert record.updated_at == updated_at
