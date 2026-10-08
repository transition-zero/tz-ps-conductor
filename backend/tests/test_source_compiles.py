from __future__ import annotations

import warnings
from pathlib import Path

import pytest

BACKEND = Path(__file__).parents[1]
SOURCES = sorted([*(BACKEND / "src").rglob("*.py"), *BACKEND.glob("libs/*/src/**/*.py")])


@pytest.mark.parametrize("path", SOURCES, ids=lambda p: str(p.relative_to(BACKEND)))
def test_source_compiles_without_syntax_warning(path: Path) -> None:
    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        compile(path.read_bytes(), str(path), "exec")
