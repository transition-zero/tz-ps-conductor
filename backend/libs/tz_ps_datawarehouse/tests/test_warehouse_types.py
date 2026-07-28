"""Tests for the NetworkWarehouse value types."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import VersionId, VersionInfo


def _version_info(**overrides: Any) -> VersionInfo:
    defaults: dict[str, Any] = {
        "version_id": VersionId("v1"),
        "version_number": 1,
        "title": "Initial version",
        "created_at": datetime(2026, 1, 1),
    }
    return VersionInfo(**{**defaults, **overrides})


class TestVersionInfo:
    def test_defaults_description_to_empty_string(self) -> None:
        info = _version_info()
        assert info.description == ""

    def test_defaults_parent_version_id_to_none(self) -> None:
        info = _version_info()
        assert info.parent_version_id is None

    def test_round_trips_fields(self) -> None:
        info = _version_info(
            description="Adds a solar plant",
            version_number=2,
            parent_version_id=VersionId("v1"),
        )
        assert info.version_id == VersionId("v1")
        assert info.version_number == 2
        assert info.title == "Initial version"
        assert info.description == "Adds a solar plant"
        assert info.parent_version_id == VersionId("v1")

    def test_is_frozen(self) -> None:
        info = _version_info()
        with pytest.raises(ValidationError):
            info.title = "changed"

    def test_extra_field_rejected(self) -> None:
        with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
            _version_info(unexpected="field")

    def test_missing_required_field_rejected(self) -> None:
        with pytest.raises(ValidationError):
            VersionInfo(version_id=VersionId("v1"), version_number=1, created_at=datetime.now())  # type: ignore[call-arg]
