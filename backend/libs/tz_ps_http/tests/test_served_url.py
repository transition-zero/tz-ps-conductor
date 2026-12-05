from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_http.mcp import find_served_url, write_served_url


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
