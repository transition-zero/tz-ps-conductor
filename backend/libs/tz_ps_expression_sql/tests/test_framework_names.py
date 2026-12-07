from __future__ import annotations

import ast
from pathlib import Path

import pytest
import tz_ps_expression_sql

_PACKAGE = Path(tz_ps_expression_sql.__file__).parent


@pytest.mark.inspects_code
def test_the_package_holds_no_name_pypsa_declares() -> None:
    # Arrange
    names = {"Bus", "marginal_price", "opex", "shut_down", "start_up"}

    # Act
    found = [
        f"{path.name}: {node.value!r}"
        for path in sorted(_PACKAGE.rglob("*.py"))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Constant) and node.value in names
    ]

    # Assert
    assert found == []
