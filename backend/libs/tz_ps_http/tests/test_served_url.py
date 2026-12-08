from __future__ import annotations

import json
import logging
import os
from pathlib import Path

import pytest
from tz_ps_http.mcp import discard_served_url, find_served_url, write_served_url


def test_a_written_record_is_found_while_its_process_runs(tmp_path: Path) -> None:
    # Arrange
    state = tmp_path / "state"

    # Act
    write_served_url(state, "http://127.0.0.1:61234/")

    # Assert
    assert find_served_url(state) == "http://127.0.0.1:61234/"
    assert [path.name for path in state.iterdir()] == ["served-url.json"]


@pytest.mark.parametrize(
    "text",
    [
        "not json",
        "[]",
        '{"url": "http://127.0.0.1:61234/"}',
        '{"url": "http://127.0.0.1:61234/", "pid": 0}',
        '{"url": "http://127.0.0.1:61234/", "pid": "1"}',
        '{"url": 61234, "pid": 1}',
    ],
)
def test_a_record_that_does_not_name_a_url_and_a_process_is_not_found(
    tmp_path: Path, text: str
) -> None:
    # Arrange
    (tmp_path / "served-url.json").write_text(text, encoding="utf-8")

    # Act
    found = find_served_url(tmp_path)

    # Assert
    assert found is None


def test_a_record_that_cannot_be_removed_is_logged_not_raised(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    state = tmp_path / "state"
    # A folder in the record's place, which unlink cannot remove.
    (state / "served-url.json" / "inner").mkdir(parents=True)

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_http.mcp.served_url"):
        discard_served_url(state)

    # Assert
    assert "was not removed" in caplog.text


@pytest.mark.skipif(os.name == "nt", reason="Windows trusts every record's pid")
def test_a_record_whose_pid_is_too_large_for_a_process_is_not_found(tmp_path: Path) -> None:
    # Arrange
    state = tmp_path / "state"
    state.mkdir()
    record = {"url": "http://127.0.0.1:61234/", "pid": 2**70}
    (state / "served-url.json").write_text(json.dumps(record), encoding="utf-8")

    # Act
    found = find_served_url(state)

    # Assert
    assert found is None
