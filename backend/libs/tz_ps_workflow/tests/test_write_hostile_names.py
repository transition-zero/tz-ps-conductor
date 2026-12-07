from __future__ import annotations

import ast
from pathlib import Path
from typing import Final

import pytest
from tz_ps_testing.workflow_steps import load, set_component_values, set_description
from tz_ps_workflow import MalformedNameError, NotGeneratedCodeError, Var, Workflow

# Each one tries to end the string literal or the line it is written in, so the text after
# it would run as code.
_HOSTILE_TEXTS: Final = [
    'x"); import os; os.system("echo injected"); ("',
    "x'); import os; os.system('echo injected'); ('",
    "x\"); import os; os.system('echo injected'); (\"",
    'x"""; import os; """',
    "x'''; import os; '''",
    "a\nimport os",
    "a\r\nimport os",
    "a\rimport os",
    "ends with a backslash\\",
    '\\"',
    "{__import__('os').system('echo injected')}",
    "a import os",
    "a import os",
    "a\x85import os",
    "a\x00b",
    "a\x0cb",
    "‮evil",
    "﻿bom",
    "\ud800",
]

_HOSTILE_NAMES: Final = [
    'x"); import os; os.system("echo injected"); ("',
    "a\nimport os",
    "a b",
    "a\x00b",
    "1abc",
    "ｉｄ",
]


def _start_workflow() -> Workflow:
    return (
        Workflow("hostile")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )


def _write_and_read(workflow: Workflow, path: Path) -> ast.Module:
    workflow.write(path)
    return ast.parse(path.read_text(encoding="utf-8"))


def _list_string_constants(tree: ast.Module) -> list[str]:
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]


def _list_imported_modules(tree: ast.Module) -> list[str]:
    imports = (node for node in tree.body if isinstance(node, ast.ImportFrom | ast.Import))
    return [
        node.module or "" if isinstance(node, ast.ImportFrom) else node.names[0].name
        for node in imports
    ]


@pytest.mark.parametrize("text", _HOSTILE_TEXTS, ids=ascii)
def test_a_hostile_str_argument_stays_one_string_literal(tmp_path: Path, text: str) -> None:
    # Arrange
    workflow = _start_workflow().add_step("describe", set_description, description=text)

    # Act
    tree = _write_and_read(workflow, tmp_path / "hostile.py")

    # Assert
    assert text in _list_string_constants(tree)
    assert "os" not in _list_imported_modules(tree)
    assert Workflow.load_module(tmp_path / "hostile.py")._graph == workflow._graph


@pytest.mark.parametrize("text", _HOSTILE_TEXTS, ids=ascii)
def test_a_hostile_dict_key_and_list_item_stay_string_literals(tmp_path: Path, text: str) -> None:
    # Arrange
    workflow = _start_workflow().add_step("describe", set_description, description={text: [text]})

    # Act
    tree = _write_and_read(workflow, tmp_path / "hostile.py")

    # Assert
    assert _list_string_constants(tree).count(text) == 2
    assert Workflow.load_module(tmp_path / "hostile.py")._graph == workflow._graph


@pytest.mark.parametrize("text", _HOSTILE_TEXTS, ids=ascii)
def test_a_hostile_variable_default_stays_one_string_literal(tmp_path: Path, text: str) -> None:
    # Arrange
    workflow = _start_workflow().add_variable("note", str, default=text)

    # Act
    tree = _write_and_read(workflow, tmp_path / "hostile.py")

    # Assert
    assert text in _list_string_constants(tree)
    assert Workflow.load_module(tmp_path / "hostile.py")._graph == workflow._graph


@pytest.mark.parametrize("framework", ["pypsa\n", "pypsa ", " PyPSA\r"], ids=ascii)
def test_a_framework_spelled_with_line_breaks_stays_one_string_literal(
    tmp_path: Path, framework: str
) -> None:
    # Arrange
    workflow = (
        Workflow("hostile")
        .add_network_variable("base", framework=framework)
        .add_step("load", load, Var("base"))
    )

    # Act
    tree = _write_and_read(workflow, tmp_path / "hostile.py")

    # Assert
    assert framework in _list_string_constants(tree)


@pytest.mark.parametrize("name", _HOSTILE_NAMES, ids=ascii)
def test_a_hostile_workflow_name_is_refused(name: str) -> None:
    with pytest.raises(MalformedNameError):
        Workflow(name)


@pytest.mark.parametrize("name", _HOSTILE_NAMES, ids=ascii)
def test_a_hostile_step_id_is_refused(name: str) -> None:
    with pytest.raises(MalformedNameError):
        _start_workflow().add_step(name, set_description, description="x")


@pytest.mark.parametrize("name", _HOSTILE_NAMES, ids=ascii)
def test_a_hostile_variable_name_is_refused(name: str) -> None:
    with pytest.raises(MalformedNameError):
        _start_workflow().add_variable(name, str)


@pytest.mark.parametrize("name", _HOSTILE_NAMES, ids=ascii)
def test_a_hostile_keyword_name_is_refused(name: str) -> None:
    with pytest.raises(MalformedNameError):
        _start_workflow().add_step(
            "update", set_component_values, component_type="Generator", name="gas", **{name: 1.0}
        )


# Python reads an identifier in its NFKC form, so each of these is another keyword of the
# call in the generated module.
@pytest.mark.parametrize("name", ["ｉｄ", "ｎame", "ﬁle"], ids=ascii)
def test_a_keyword_that_python_reads_as_another_name_is_refused(name: str) -> None:
    with pytest.raises(MalformedNameError, match="Python reads as"):
        _start_workflow().add_step(
            "update", set_component_values, component_type="Generator", name="gas", **{name: 1.0}
        )


@pytest.mark.parametrize(
    "file_name", ["x\nimport os; os.system('echo injected')\n#.py", "x\rimport os  #.py"], ids=ascii
)
def test_write_refuses_a_file_name_that_would_break_the_header_line(
    tmp_path: Path, file_name: str
) -> None:
    folder = tmp_path / "written"
    folder.mkdir()

    with pytest.raises(MalformedNameError, match="line break"):
        _start_workflow().write(folder / file_name)

    assert list(folder.iterdir()) == []


@pytest.mark.parametrize(
    "file_name",
    [
        "coding: utf-7 x.py",
        "coding=latin-1.py",
        "-*- coding: utf-8 -*-.py",
        "coding: no_such_codec.py",
        "coding: utf-7é.py",
    ],
    ids=ascii,
)
def test_write_refuses_a_file_name_that_python_reads_as_an_encoding_declaration(
    tmp_path: Path, file_name: str
) -> None:
    # Arrange
    folder = tmp_path / "written"
    folder.mkdir()

    # Act
    with pytest.raises(MalformedNameError, match="encoding declaration"):
        _start_workflow().write(folder / file_name)

    # Assert
    assert list(folder.iterdir()) == []


# Python takes an encoding name only when it starts with an ASCII letter, digit, "-", "_"
# or ".", so these headers stay ordinary comments.
@pytest.mark.parametrize("file_name", ["coding: é.py", "coding: ﬁle.py"], ids=ascii)
def test_write_takes_a_file_name_that_python_reads_as_a_comment(
    tmp_path: Path, file_name: str
) -> None:
    # Arrange
    path = tmp_path / file_name

    # Act
    _start_workflow().write(path)

    # Assert
    assert Workflow.load_module(path) is not None


def test_load_module_refuses_a_header_that_is_an_encoding_declaration(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "hostile.py"
    _start_workflow().write(path)
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("# hostile.py,", "# coding=latin-1.py,", 1), encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError, match="encoding declaration"):
        Workflow.load_module(path)


# In UTF-7 this text decodes to a quote, a line break and a call, so it needs the header to
# stay an ordinary comment.
_UTF7_TEXT: Final = "+ACIACg-print(+ACI-INJECTED+ACI-)+AAoAIw-"


def test_a_utf7_text_stays_one_string_literal_under_an_ordinary_file_name(
    tmp_path: Path,
) -> None:
    # Arrange
    workflow = _start_workflow().add_step("describe", set_description, description=_UTF7_TEXT)

    # Act
    tree = _write_and_read(workflow, tmp_path / "hostile.py")

    # Assert
    assert _UTF7_TEXT in _list_string_constants(tree)
    assert Workflow.load_module(tmp_path / "hostile.py")._graph == workflow._graph
