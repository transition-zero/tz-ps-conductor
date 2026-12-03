import pytest


def test_fails_on_purpose_so_the_tests_gate_stays_red() -> None:
    pytest.fail("Fails on purpose, so the tests gate stays red.")
