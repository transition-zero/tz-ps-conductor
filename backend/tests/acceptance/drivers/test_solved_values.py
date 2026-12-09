import pytest

from tests.acceptance.drivers.solved_values import confirm_delay


def test_a_delay_read_shorter_than_its_input_fails_naming_both_lengths() -> None:
    # Act
    with pytest.raises(AssertionError) as failed:
        confirm_delay("pipe", [1.0, 2.0, 3.0], [-3.0, -1.0], 1)

    # Assert
    assert "3 values" in str(failed.value)
    assert "found 2" in str(failed.value)


def test_a_delayed_delivery_is_confirmed() -> None:
    confirm_delay("pipe", [1.0, 2.0, 3.0], [-3.0, -1.0, -2.0], 1)
