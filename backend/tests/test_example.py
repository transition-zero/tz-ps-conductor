"""Example test demonstrating the canonical pytest structure."""

from tz_ps_composer import greeting


def test_greeting() -> None:
    assert greeting() == "hello"
