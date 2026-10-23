"""Tests for the VersionInfo value type."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import AuthoringStep, VersionId, VersionInfo


def _build_version_info(**overrides: Any) -> VersionInfo:
    defaults: dict[str, Any] = {
        "version_id": VersionId("v1"),
        "version_number": 1,
        "title": "Initial version",
        "created_at": datetime(2026, 1, 1),
    }
    return VersionInfo(**{**defaults, **overrides})


class TestVersionInfo:
    def test_defaults_description_to_empty_string(self) -> None:
        info = _build_version_info()
        assert info.description == ""

    def test_defaults_parent_version_id_to_none(self) -> None:
        info = _build_version_info()
        assert info.parent_version_id is None

    def test_round_trips_fields(self) -> None:
        info = _build_version_info(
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
        info = _build_version_info()
        with pytest.raises(ValidationError):
            info.title = "changed"

    def test_extra_field_rejected(self) -> None:
        with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
            _build_version_info(unexpected="field")

    def test_missing_required_field_rejected(self) -> None:
        with pytest.raises(ValidationError):
            VersionInfo(version_id=VersionId("v1"), version_number=1, created_at=datetime.now())  # type: ignore[call-arg]


class TestVersionIdLatest:
    def test_latest_uses_the_reserved_prefix(self) -> None:
        assert VersionId.LATEST.startswith("@")

    def test_latest_survives_a_round_trip_by_equality_not_identity(self) -> None:
        info = _build_version_info(parent_version_id=VersionId.LATEST)
        assert info.parent_version_id == VersionId.LATEST
        assert info.parent_version_id is not VersionId.LATEST

    def test_a_version_id_is_still_a_string(self) -> None:
        assert VersionId("abc") == "abc"
        assert int(VersionId("12345")) == 12345

    def test_serializes_as_a_bare_string(self) -> None:
        info = _build_version_info(version_id=VersionId("abc"))
        assert '"version_id":"abc"' in info.model_dump_json()

    def test_schema_is_a_plain_string(self) -> None:
        assert VersionInfo.model_json_schema()["properties"]["version_id"]["type"] == "string"


class TestAuthoringStep:
    @pytest.mark.parametrize("text", ["", "raise-loop/3\nsave", "save\r", "save\x00"])
    def test_a_step_key_a_commit_trailer_cannot_carry_is_refused(self, text: str) -> None:
        with pytest.raises(ValidationError, match="step_key"):
            AuthoringStep(workflow_run_id="run-1", step_key=text)

    @pytest.mark.parametrize("text", ["", "run\n1"])
    def test_a_run_id_a_commit_trailer_cannot_carry_is_refused(self, text: str) -> None:
        with pytest.raises(ValidationError, match="workflow_run_id"):
            AuthoringStep(workflow_run_id=text, step_key="save")

    def test_a_step_key_of_a_loop_pass_is_kept_as_given(self) -> None:
        step = AuthoringStep(workflow_run_id="run-1", step_key="raise-loop/3/save")

        assert step.step_key == "raise-loop/3/save"
