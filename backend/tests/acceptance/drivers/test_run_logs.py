import pytest

from tests.acceptance.drivers.run_logs import confirm_log_read_whole


def test_a_page_shorter_than_the_limit_holds_the_whole_log() -> None:
    # Act
    confirm_log_read_whole(9, 10)


def test_a_full_page_may_leave_lines_unread() -> None:
    # Act and Assert
    with pytest.raises(AssertionError, match="more than one page"):
        confirm_log_read_whole(10, 10)
