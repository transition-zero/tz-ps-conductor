from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from tz_ps_models import ProjectModel, ProjectRecord


def test_a_record_carries_the_project_and_both_stamps() -> None:
    # Arrange
    created_at = datetime(2026, 9, 21, 9, 14, tzinfo=UTC)
    updated_at = datetime(2026, 9, 21, 11, 2, tzinfo=UTC)

    # Act
    record = ProjectRecord(
        project=ProjectModel(name="acme", description="2030 pathways"),
        created_at=created_at,
        updated_at=updated_at,
    )

    # Assert
    assert record.project == ProjectModel(name="acme", description="2030 pathways")
    assert record.created_at == created_at
    assert record.updated_at == updated_at


def test_the_reserved_token_is_not_a_legal_project_name() -> None:
    # Act / Assert
    with pytest.raises(ValidationError):
        ProjectModel(name="_unassigned")


def test_the_empty_name_is_still_legal() -> None:
    # Act
    model = ProjectModel(name="")

    # Assert
    assert model.name == ""
