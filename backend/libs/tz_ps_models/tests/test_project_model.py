from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from tz_ps_models import ProjectModel, ProjectRecord


def test_a_record_carries_the_project_and_both_stamps() -> None:
    # Arrange
    stamped = datetime(2026, 9, 21, 9, 14, tzinfo=UTC)

    # Act
    record = ProjectRecord(
        project=ProjectModel(name="acme", description="2030 pathways"),
        created_at=stamped,
        updated_at=stamped,
    )

    # Assert
    assert record.project.name == "acme"
    assert record.created_at == record.updated_at == stamped


def test_the_reserved_token_is_not_a_legal_project_name() -> None:
    # Arrange / Act / Assert
    with pytest.raises(ValidationError):
        ProjectModel(name="_unassigned")


def test_the_empty_name_is_still_legal() -> None:
    # Arrange / Act
    model = ProjectModel(name="")

    # Assert
    assert model.name == ""
