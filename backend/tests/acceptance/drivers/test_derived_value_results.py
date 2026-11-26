import pytest

from tests.acceptance.drivers.derived_value_results import (
    CalculatedRow,
    CalculatedValue,
    confirm_only_row_total,
)


def _make_value(*rows: CalculatedRow) -> CalculatedValue:
    return CalculatedValue("objective", "USD", (), rows, None)


def test_one_row_for_no_component_matches_its_total() -> None:
    # Act
    confirm_only_row_total(_make_value(CalculatedRow(None, 5.0, None)), None, 5.0)


def test_an_extra_component_row_fails_the_check() -> None:
    # Arrange
    found = _make_value(CalculatedRow(None, 5.0, None), CalculatedRow("ccgt", 2.0, None))
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_only_row_total(found, None, 5.0)


def test_one_row_for_another_component_fails_the_check() -> None:
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_only_row_total(_make_value(CalculatedRow("ccgt", 5.0, None)), None, 5.0)
