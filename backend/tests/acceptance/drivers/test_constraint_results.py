from typing import Any

import pytest

from tests.acceptance.drivers.constraint_results import confirm_binding_in


def _make_result(flags: list[Any], total: float | None = None) -> dict[str, Any]:
    def by_time(values: list[Any], row_total: float | None) -> dict[str, Any]:
        return {"dimensions": ["time"], "rows": [{"values": values, "total": row_total}]}

    binding_total = sum(flags) if total is None else total
    return {
        "name": "cap",
        "binding": by_time(flags, binding_total),
        "dual": by_time([0.5] * len(flags), None),
    }


@pytest.mark.parametrize("flags", [[1.0, 0.0], [True, False], [1.0, 1.0]])
def test_binding_counts_each_snapshot_flagged_1(flags: list[Any]) -> None:
    # Act
    confirm_binding_in(_make_result(flags), sum(flags), 2)


def test_binding_refuses_a_flag_that_is_neither_0_nor_1() -> None:
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_binding_in(_make_result([2.0, 0.0]), 2, 2)


def test_binding_refuses_a_total_other_than_the_count_of_flags() -> None:
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_binding_in(_make_result([1.0, 1.0], total=-1.0), 2, 2)
