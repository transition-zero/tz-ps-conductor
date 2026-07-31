from __future__ import annotations

from tz_ps_http.app import _detail_of

from tz_ps_composer import ProjectMismatchError, UnknownProjectError


def test_a_key_error_is_not_quoted_twice() -> None:
    assert _detail_of(UnknownProjectError("ghost")) == "no project 'ghost'"


def test_a_value_error_reads_as_written() -> None:
    assert _detail_of(ProjectMismatchError("network belongs to 'acme'")) == (
        "network belongs to 'acme'"
    )
