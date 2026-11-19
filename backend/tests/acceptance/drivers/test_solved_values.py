import pytest

from tests.acceptance.drivers.solved_values import (
    confirm_delay,
    confirm_groups,
    confirm_no_values_per_snapshot,
)


def test_a_delay_read_shorter_than_its_input_fails_naming_both_lengths() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_delay("pipe", [1.0, 2.0, 3.0], [-3.0, -1.0], 1)

    # Assert
    assert "3 values" in str(failed.value)
    assert "found 2" in str(failed.value)


def test_a_delayed_delivery_is_confirmed() -> None:
    confirm_delay("pipe", [1.0, 2.0, 3.0], [-3.0, -1.0, -2.0], 1)


def test_groups_that_hold_the_expected_values_are_confirmed() -> None:
    confirm_groups("supply", {("gas", "north"): [40.0]}, {("gas", "north"): [40.0]})


def test_a_group_more_than_expected_fails_naming_it() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_groups("supply", {("gas",): [40.0], (None,): [0.0]}, {("gas",): [40.0]})

    # Assert
    assert "None" in str(failed.value)


def test_a_group_with_another_value_fails_naming_both_values() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_groups("supply", {("gas",): [39.0]}, {("gas",): [40.0]})

    # Assert
    assert "40.0" in str(failed.value)
    assert "39.0" in str(failed.value)


def test_a_group_missing_a_snapshot_fails_naming_the_gap() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_groups("supply", {("gas",): [20.0, None, 20.0]}, {("gas",): [20.0, 0.0, 20.0]})

    # Assert
    assert "None" in str(failed.value)


def test_a_group_with_values_per_snapshot_fails_a_measure_that_does_not_vary() -> None:
    with pytest.raises(AssertionError, match="no value at each snapshot"):
        confirm_no_values_per_snapshot("installed_capacity", {(): [20.0, 20.0]})


def test_no_group_at_all_fails_a_measure_that_does_not_vary() -> None:
    with pytest.raises(AssertionError, match="no value at each snapshot"):
        confirm_no_values_per_snapshot("installed_capacity", {})
