import pytest

from tests.acceptance.drivers.attribute_refusals import confirm_rules_broken
from tests.acceptance.drivers.interfaces import RuleBroken

_LOCATION = "techs.ac.flow_cap_max"


def test_a_short_start_and_a_longer_one_each_match_their_own_message() -> None:
    # Arrange
    expected = [RuleBroken(_LOCATION, "must"), RuleBroken(_LOCATION, "must be positive")]
    found = [(_LOCATION, "must name a tech"), (_LOCATION, "must be positive")]
    # Act
    confirm_rules_broken(expected, found)


def test_one_message_never_matches_two_expected_starts() -> None:
    # Arrange
    expected = [RuleBroken(_LOCATION, "must"), RuleBroken(_LOCATION, "must be positive")]
    found = [(_LOCATION, "must be positive"), (_LOCATION, "is not a number")]
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_rules_broken(expected, found)


def test_a_message_at_another_location_does_not_match() -> None:
    # Arrange
    expected = [RuleBroken(_LOCATION, "must be positive")]
    found = [("techs.pv.flow_cap_max", "must be positive")]
    # Act and Assert
    with pytest.raises(AssertionError):
        confirm_rules_broken(expected, found)
