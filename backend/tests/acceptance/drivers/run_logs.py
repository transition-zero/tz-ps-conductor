from collections.abc import Sequence


def confirm_log_line_count(source: str, text: str, count: int | None, lines: Sequence[str]) -> None:
    """``lines`` are the texts of the log's lines from ``source``. None for ``count`` is at
    least one."""
    holding = [line for line in lines if text in line]
    if (count is None and holding) or len(holding) == count:
        return
    expected = "at least 1" if count is None else str(count)
    raise AssertionError(
        f"expected {expected} lines from {source} holding {text!r}, found {len(holding)} in "
        f"{list(lines)}"
    )


def confirm_log_read_whole(line_count: int, limit: int) -> None:
    """An exact count is only sound on the whole log, and a page that reaches ``limit`` may
    have more lines after it."""
    if line_count >= limit:
        raise AssertionError(
            f"expected the run log within one page of {limit} lines, found a full page: "
            "the log may run to more than one page"
        )
