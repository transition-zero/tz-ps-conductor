"""Tests for the filesystem-path helpers shared by the JSON warehouse adapters."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse.adapters.outbound._paths import project_segment, validate_path_segment


class TestProjectSegment:
    def test_empty_string_maps_to_the_reserved_segment(self) -> None:
        assert project_segment("") == "__unassigned__"

    def test_a_real_name_passes_through_unchanged(self) -> None:
        assert project_segment("acme") == "acme"

    def test_rejects_a_path_traversal_name(self) -> None:
        with pytest.raises(ValueError, match="not a valid path segment"):
            project_segment("../escape")

    def test_rejects_the_reserved_segment_used_as_a_real_project_name(self) -> None:
        with pytest.raises(ValueError, match="reserved"):
            project_segment("__unassigned__")


class TestValidatePathSegment:
    def test_still_rejects_empty_string(self) -> None:
        # Unlike project_segment, the generic helper (used for network names,
        # which must always be real) has no "" special case.
        with pytest.raises(ValueError, match="not a valid path segment"):
            validate_path_segment("", "name")
