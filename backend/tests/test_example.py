"""Example test demonstrating the canonical pytest structure."""

from tz_ps_composer import greeting


def test_example_fixture(example_fixture: str) -> None:
    assert example_fixture == "hello"


def test_greeting() -> None:
    assert greeting() == "hello"
