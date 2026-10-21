from __future__ import annotations

from pathlib import Path

_README = Path(__file__).resolve().parents[1] / "README.md"
_SIZING_SECTION = "### Each solve runs in a process of its own"


def _read_section(heading: str) -> str:
    text = _README.read_text(encoding="utf-8")
    start = text.index(heading)
    end = text.find("\n### ", start + len(heading))
    return text[start:end]


def test_the_sizing_rule_states_the_sienna_runtime_minimum() -> None:
    from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES

    # Act
    section = _read_section(_SIZING_SECTION)

    # Assert
    assert f"`{MINIMUM_SOLVE_MEMORY_LIMIT_BYTES}`" in section
