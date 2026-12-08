from __future__ import annotations

import types
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import pytest
from tz_ps_workflow import (
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    LoopItem,
    NotGeneratedCodeError,
    Output,
    TypeMismatchError,
    Var,
    Workflow,
)
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow.steps import Add, Scale, load, save, solve, update_component

_PASS_HEAD = "def years_pass(loop_input: Network, loop_item: int, load_growth: float) -> Network:\n"
_CUT_YEAR = '    cut_year_output = slice_year(loop_input, year=loop_item, id="cut-year")\n'
_FOR_EACH = """\
    for_each(
        years_pass,
        start=load_output,
        items=years_of_base_output,
        id="years",
        load_growth=load_growth,
    )
"""
_RETURN = "    return grow_load_output\n"

# The hand edit of the design: the load of the 2032 solve alone rises.
_RAISE_2032 = (
    (
        f"{_PASS_HEAD}{_CUT_YEAR}",
        f"{_PASS_HEAD}{_CUT_YEAR}"
        "    if loop_item == 2032:\n"
        "        if_2032_output = update_component(\n"
        "            cut_year_output,\n"
        '            component_type="Load",\n'
        '            name="demand",\n'
        "            p_set=Scale(1.2),\n"
        '            id="raise-2032",\n'
        "        )\n"
        "    else:\n"
        "        if_2032_output = cut_year_output\n",
    ),
    (
        '    solve_output = solve(cut_year_output, id="solve")\n',
        '    solve_output = solve(if_2032_output, id="solve")\n',
    ),
)


def _build_raised_2032(year_steps: types.ModuleType) -> Workflow:
    raise_2032 = Branch().add_step(
        "raise-2032", update_component, Output("cut-year"), "Load", "demand", p_set=Scale(1.2)
    )
    body = (
        LoopBody()
        .add_step("cut-year", year_steps.slice_year, LoopInput(), year=LoopItem())
        .add_condition("if-2032", Equal(LoopItem(), 2032), then=raise_2032, otherwise=Branch())
        .add_step("solve", solve, Output("if-2032"))
        .add_step(
            "carry",
            year_steps.add_built_assets,
            LoopInput(),
            Output("solve").network,
            year=LoopItem(),
        )
        .add_step(
            "grow-load",
            update_component,
            Output("carry"),
            "Load",
            "demand",
            p_set=Scale(Var("load_growth")),
        )
    )
    return (
        Workflow("ten-years")
        .add_network_variable("base", framework="pypsa")
        .add_variable("load_growth", float, default=1.05)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", year_steps.list_years, Output("load"))
        .add_for_each("years", start=Output("load"), items=Output("years-of-base"), body=body)
    )


def _build_years_in_raise_loop(year_steps: types.ModuleType) -> Workflow:
    raise_loop = (
        LoopBody()
        .add_step("years-of-input", year_steps.list_years, LoopInput())
        .add_for_each(
            "years",
            start=LoopInput(),
            items=Output("years-of-input"),
            body=LoopBody().add_step(
                "cut-year", year_steps.slice_year, LoopInput(), year=LoopItem()
            ),
        )
        .set_finished_when(Var("is_done"), value=Output("years"))
    )
    return (
        Workflow("years-in-a-loop")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool)
        .add_step("load", load, Var("base"))
        .add_loop_until("raise-loop", body=raise_loop, max_passes=3)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_raise_loop_in_years_in_a_branch(year_steps: types.ModuleType) -> Workflow:
    raise_loop = (
        LoopBody()
        .add_step("raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(1.0))
        .set_finished_when(Var("is_done"), value=Output("raise"))
    )
    body = (
        LoopBody()
        .add_step("cut-year", year_steps.slice_year, LoopInput(), year=LoopItem())
        .add_loop_until("raise-loop", body=raise_loop, max_passes=3)
    )
    then = Branch().add_for_each("years", items=Output("years-of-base"), body=body)
    return (
        Workflow("loop-in-years")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", year_steps.list_years)
        .add_step("reload", load, Var("base"))
        .add_condition("if-done", Var("is_done"), then=then, otherwise=Branch())
    )


_SAMPLES: dict[str, Callable[[types.ModuleType], Workflow]] = {
    "raised_2032.py": _build_raised_2032,
    "years_in_a_loop.py": _build_years_in_raise_loop,
    "loop_in_years.py": _build_raise_loop_in_years_in_a_branch,
}


def _write_twice(folder: Path, workflow: Workflow, file_name: str) -> tuple[str, str]:
    workflow.write(folder / file_name)
    first = (folder / file_name).read_text(encoding="utf-8")
    Workflow.load_module(folder / file_name).write(folder / file_name)
    return first, (folder / file_name).read_text(encoding="utf-8")


def test_the_proving_workflow_reads_back_to_its_graph_and_generates_an_equal_file(
    tmp_path: Path, ten_years: Workflow
) -> None:
    ten_years.write(tmp_path / "ten_years.py")
    first = (tmp_path / "ten_years.py").read_text(encoding="utf-8")

    loaded = Workflow.load_module(tmp_path / "ten_years.py")

    # A call given by position and the same call given by keyword are written one way
    # (#1438 decision 14), so two graphs compare by the module each one writes.
    assert build_module_text(loaded._graph, "ten_years.py") == build_module_text(
        ten_years._graph, "ten_years.py"
    )
    loaded.write(tmp_path / "ten_years.py")
    assert (tmp_path / "ten_years.py").read_text(encoding="utf-8") == first


@pytest.mark.parametrize("file_name", sorted(_SAMPLES))
def test_each_loop_over_a_list_reads_back_to_the_graph_that_it_was_written_from(
    tmp_path: Path, year_steps: types.ModuleType, file_name: str
) -> None:
    workflow = _SAMPLES[file_name](year_steps)

    first, second = _write_twice(tmp_path, workflow, file_name)

    assert second == first
    # A call given by position and the same call given by keyword are written one way
    # (#1438 decision 14), so two graphs compare by the module each one writes.
    loaded = Workflow.load_module(tmp_path / file_name)
    assert build_module_text(loaded._graph, file_name) == build_module_text(
        workflow._graph, file_name
    )


def _apply_edits(text: str, edits: tuple[tuple[str, str], ...]) -> str:
    for old, new in edits:
        assert text.count(old) == 1, old
        text = text.replace(old, new)
    return text


def test_load_module_reads_a_hand_edit_of_a_pass_inside_the_grammar_into_the_same_graph(
    tmp_path: Path, ten_years: Workflow, year_steps: types.ModuleType
) -> None:
    # Arrange
    ten_years.write(tmp_path / "ten_years.py")
    written = (tmp_path / "ten_years.py").read_text(encoding="utf-8")
    (tmp_path / "ten_years.py").write_text(_apply_edits(written, _RAISE_2032), encoding="utf-8")
    expected = _build_raised_2032(year_steps)

    # Act
    loaded = Workflow.load_module(tmp_path / "ten_years.py")

    # Assert
    # A call given by position and the same call given by keyword are written one way
    # (#1438 decision 14), so two graphs compare by the module each one writes.
    assert build_module_text(loaded._graph, "ten_years.py") == build_module_text(
        expected._graph, "ten_years.py"
    )


@dataclass(frozen=True)
class _Edit:
    """``at`` is the first part of the edited text that the parser must refuse."""

    old: str
    new: str
    at: str
    says: str


_REFUSED: dict[str, _Edit] = {
    "a pass with no item": _Edit(
        _PASS_HEAD,
        "def years_pass(loop_input: Network, load_growth: float) -> Network:\n",
        "load_growth: float) -> Network",
        "a pass function of for_each takes loop_item after loop_input",
    ),
    "a pass with its input alone": _Edit(
        _PASS_HEAD,
        "def years_pass(loop_input: Network) -> Network:\n",
        "def years_pass",
        "a pass function of for_each takes loop_item after loop_input",
    ),
    "a pass that ends with no output": _Edit(
        _RETURN,
        "    return [grow_load_output]\n",
        "return [",
        "ends with return <the output of its last step>",
    ),
    "a pass with a stop test": _Edit(
        _CUT_YEAR,
        f"    if load_growth > 2.0:\n        return loop_input\n{_CUT_YEAR}",
        "if load_growth",
        "an if has an else",
    ),
    "a loop with no items": _Edit(
        _FOR_EACH,
        _FOR_EACH.replace("items=years_of_base_output", "values=years_of_base_output"),
        "for_each(",
        "for_each takes items=",
    ),
    "a loop with no start": _Edit(
        _FOR_EACH,
        _FOR_EACH.replace("        start=load_output,\n", ""),
        "for_each(",
        "for_each takes start=",
    ),
    "the item outside a pass": _Edit(
        _FOR_EACH,
        _FOR_EACH.replace("start=load_output", "start=loop_item"),
        "loop_item,\n        items=",
        "loop_item names no variable",
    ),
}


def _find_position(text: str, part: str) -> tuple[int, int]:
    assert text.count(part) == 1, part
    before = text[: text.index(part)]
    return before.count("\n") + 1, len(before) - (before.rfind("\n") + 1) + 1


@pytest.mark.parametrize("case", sorted(_REFUSED))
def test_the_parser_refuses_a_loop_over_a_list_outside_the_grammar_at_its_first_such_part(
    tmp_path: Path, ten_years: Workflow, case: str
) -> None:
    # Arrange
    edit = _REFUSED[case]
    ten_years.write(tmp_path / "ten_years.py")
    written = (tmp_path / "ten_years.py").read_text(encoding="utf-8")
    text = _apply_edits(written, ((edit.old, edit.new),))
    (tmp_path / "ten_years.py").write_text(text, encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "ten_years.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == _find_position(text, edit.at)
    assert edit.says in refusal.value.message


_LOAD_IMPORT = "    load,\n"

_CAUSED: dict[str, tuple[tuple[tuple[str, str], ...], str]] = {
    "items in a list": (
        (
            (
                _FOR_EACH,
                _FOR_EACH.replace("items=years_of_base_output", "items=[years_of_base_output]"),
            ),
        ),
        "for_each(",
    ),
    "a step after the loop, while a part of its pass is outside the grammar": (
        (
            (_LOAD_IMPORT, f"{_LOAD_IMPORT}    save,\n"),
            (
                _FOR_EACH,
                f"    years_output = {_FOR_EACH.lstrip()}"
                '    save(years_output, as_new_version_of=load_growth, id="save")\n',
            ),
        ),
        "save(years_output",
    ),
}


@pytest.mark.parametrize("case", sorted(_CAUSED))
def test_a_part_that_the_builder_refuses_comes_before_a_part_of_the_pass_outside_the_grammar(
    tmp_path: Path, ten_years: Workflow, case: str
) -> None:
    # Arrange
    edits, at = _CAUSED[case]
    ten_years.write(tmp_path / "ten_years.py")
    written = (tmp_path / "ten_years.py").read_text(encoding="utf-8")
    text = _apply_edits(written, (*edits, (_RETURN, "    return [grow_load_output]\n")))
    (tmp_path / "ten_years.py").write_text(text, encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "ten_years.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == _find_position(text, at)
    assert isinstance(refusal.value.__cause__, TypeMismatchError)
