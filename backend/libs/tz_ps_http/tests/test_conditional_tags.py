from __future__ import annotations

from tz_ps_http.routes import _is_any_tag_offered, _is_unchanged

_TAG = '"a-digest"'


def test_a_quoted_tag_holding_a_star_is_not_a_wildcard() -> None:
    assert _is_any_tag_offered('"x,*,y"') is False


def test_a_bare_star_is_a_wildcard() -> None:
    assert _is_any_tag_offered("*") is True


def test_a_tag_of_a_list_matches() -> None:
    assert _is_unchanged(_TAG, f'"another", {_TAG}') is True


def test_a_weak_tag_matches_the_strong_form() -> None:
    assert _is_unchanged(_TAG, f"W/{_TAG}") is True


def test_a_list_that_names_another_tag_does_not_match() -> None:
    assert _is_unchanged(_TAG, '"another", "a-third"') is False


def test_a_star_inside_a_malformed_field_is_not_a_wildcard() -> None:
    assert _is_any_tag_offered("invalid*") is False


def test_a_tag_inside_a_malformed_field_does_not_match() -> None:
    assert _is_unchanged(_TAG, f"junk{_TAG}") is False


def test_a_list_holding_an_unquoted_member_does_not_match() -> None:
    assert _is_unchanged(_TAG, f"{_TAG}, bare") is False


def test_a_tag_holding_a_comma_matches() -> None:
    assert _is_unchanged('"a,digest"', '"another", "a,digest"') is True
