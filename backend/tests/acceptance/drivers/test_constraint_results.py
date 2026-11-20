from typing import Any

import pytest

from tests.acceptance.drivers.constraint_results import confirm_binding_in


def _make_result(flags: list[Any]) -> dict[str, Any]:
    def by_time(values: list[Any]) -> dict[str, Any]:
        return {"dimensions": ["time"], "rows": [{"values": values}]}

    return {"name": "cap", "binding": by_time(flags), "dual": by_time([0.5] * len(flags))}


@pytest.mark.parametrize("flags", [[1.0, 0.0], [True, False], [1.0, 1.0]])
def test_binding_counts_each_snapshot_flagged_1(flags: list[Any]) -> None:
    # Act
    confirm_binding_in(_make_result(flags), sum(flags), 2)


def test_binding_refuses_a_flag_that_is_neither_0_nor_1() -> None:
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_binding_in(_make_result([2.0, 0.0]), 2, 2)
