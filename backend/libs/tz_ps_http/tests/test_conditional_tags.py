from __future__ import annotations

from tz_ps_http.routes import _is_any_tag_offered, _is_unchanged, _SeriesRequest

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


def test_a_series_read_that_names_no_label_digests_what_it_digested_before_labels() -> None:
    wanted = _SeriesRequest.build("inputs", ["generators"], ["p_max_pu"], ["gas"], 2, 5)

    assert wanted.digest_parts == [
        "inputs",
        "2",
        "5",
        "1",
        "10:generators",
        "1",
        "8:p_max_pu",
        "1",
        "3:gas",
    ]


def test_a_series_read_digests_each_label_it_names() -> None:
    low = _SeriesRequest.build("inputs", coordinates={"scenario": "low"})
    high = _SeriesRequest.build("inputs", coordinates={"scenario": "high"})

    assert low.digest_parts[-3:] == ["coordinates", "1", "12:scenario=low"]
    assert low.digest_parts != high.digest_parts
