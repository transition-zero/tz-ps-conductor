from __future__ import annotations

import ast
from pathlib import Path

import pytest
import tz_ps_calliope
import tz_ps_expressions
import tz_ps_pypsa

_PACKAGE = Path(tz_ps_expressions.__file__).parent


def _list_strings(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]


@pytest.mark.inspects_code
@pytest.mark.parametrize("framework", [tz_ps_pypsa.FRAMEWORK_NAME, tz_ps_calliope.FRAMEWORK_NAME])
def test_the_expression_package_holds_no_framework_s_name_in_a_string(framework: str) -> None:
    # Act
    found = [
        f"{path.relative_to(_PACKAGE)}: {text!r}"
        for path in sorted(_PACKAGE.rglob("*.py"))
        for text in _list_strings(path)
        if framework.lower() in text.lower()
    ]

    # Assert
    assert found == []


@pytest.mark.inspects_code
@pytest.mark.parametrize(
    "name",
    [
        "Bus",
        "Generator",
        "Link",
        "Store",
        "marginal_price",
        "opex",
        "p",
        "p_max_pu",
        "p_nom_opt",
        "shut_down",
        "start_up",
    ],
)
def test_the_expression_package_holds_no_name_pypsa_declares(name: str) -> None:
    # Act
    found = [
        f"{path.relative_to(_PACKAGE)}: {text!r}"
        for path in sorted(_PACKAGE.rglob("*.py"))
        for text in _list_strings(path)
        if text == name
    ]

    # Assert
    assert found == []
