from __future__ import annotations

import sys
import warnings
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_models import NetworkRef, VersionId
from tz_ps_testing.builtin_step_stand_ins import solve
from tz_ps_testing.workflow_steps import (
    Fuel,
    calculate_component_count,
    remove_components,
    set_carrier,
    set_component_values,
    set_description,
    set_fuel_cost,
)
from tz_ps_workflow import (
    MalformedNameError,
    NotGeneratedCodeError,
    Output,
    StepPackageBrokenError,
    TypeMismatchError,
    UnknownArgumentError,
    Var,
    Workflow,
)
from tz_ps_workflow._module_parser import parse_module_text
from tz_ps_workflow.steps import Add, Scale, Set, load, save, update_component

_InstallStepPackage = Callable[..., None]


@pytest.fixture(autouse=True)
def announced_stand_ins(install_step_package: _InstallStepPackage) -> None:
    """No entry point announces the stand-in solve step, which #964 replaces."""
    install_step_package(
        "builtin-step-stand-ins", {}, {"stand_ins": "tz_ps_testing.builtin_step_stand_ins"}
    )


def _build_cheap_gas() -> Workflow:
    return (
        Workflow("cheap-gas")
        .add_variable("base", NetworkRef)
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=35.0)
        .add_step("solve", solve)
    )


_PLAIN_VALUES: tuple[object, ...] = (
    None,
    True,
    False,
    0,
    -3,
    10**30,
    -(10**30),
    2.0,
    -1.5,
    -0.0,
    1e20,
    1e-6,
    "gas",
    "",
    'say "hi"',
    "it's",
    "a\"b'c",
    "back\\slash",
    "line\nbreak\ttab\x01",
    "café ☃",
    (),
    ("gas",),
    ("Generator", "gas"),
    [],
    [1, 2.5, "x"],
    {},
    {"gas": 1.0, "coal": [1, 2]},
    {1: None, ("a", 2): True},
    Fuel.COAL,
    (Fuel.GAS, [Fuel.COAL]),
    NetworkRef(project="Demo", name="short-of-supply"),
    NetworkRef(project="Demo", name="short-of-supply", version_id=VersionId("v-1")),
    ("a value long enough that its tuple does not fit on the line of its call, with room",),
    {("k" * 50, "j" * 50): [f"item-{number:02d}" for number in range(12)]},
)


def _build_plain_values() -> Workflow:
    workflow = Workflow("plain-values").add_variable("base", NetworkRef)
    workflow.add_step("load", load, Var("base"))
    for number, value in enumerate(_PLAIN_VALUES, start=1):
        workflow.add_step(f"value-{number}", set_description, description=value)
    return workflow


def _build_retire_coal() -> Workflow:
    return (
        Workflow("retire-coal-and-raise-the-cost-of-gas")
        .add_variable("base", NetworkRef)
        .add_variable("gas_cost_per_mwh", float, default=50.0)
        .add_variable("fuel", Fuel, default=Fuel.GAS)
        .add_variable("title", str, default="Coal retired")
        .add_step("load", load, Var("base"))
        .add_step("retire", remove_components, Output("load"), "Generator", "coal-1", "coal-2")
        .add_step("recarry", set_carrier, generators=("a", "b"), carrier=Fuel.GAS)
        .add_step(
            "raise-gas",
            set_component_values,
            component_type="Generator",
            name="gas-plant-1",
            marginal_cost=Var("gas_cost_per_mwh"),
            carrier=Var("fuel"),
        )
        .add_step("count", calculate_component_count, Output("load"), "Generator")
        .add_step(
            "change",
            update_component,
            Output("raise-gas"),
            "Generator",
            "gas-plant-2",
            p_nom=Set(None),
            carrier=Set(Var("title")),
            p_max_pu=Scale(0.5),
            marginal_cost=Add(-5.0),
        )
        .add_step("save", save, as_new_version_of=Var("base"), title=Var("title"))
    )


_LONG_NAME = (
    "a-workflow-with-a-name-so-long-that-its-entry-function-cannot-fit-on-one-line-of-the-module"
)

_SAMPLES: dict[str, Callable[[], Workflow]] = {
    "cheap_gas.py": _build_cheap_gas,
    "plain_values.py": _build_plain_values,
    "retire_coal.py": _build_retire_coal,
    "empty.py": lambda: Workflow("empty"),
    "long_name.py": lambda: Workflow(_LONG_NAME).add_variable("base", NetworkRef),
}


def _write_twice(folder: Path, workflow: Workflow, file_name: str) -> tuple[str, str]:
    (folder / "first").mkdir(parents=True)
    (folder / "second").mkdir()
    workflow.write(folder / "first" / file_name)
    Workflow.load_module(folder / "first" / file_name).write(folder / "second" / file_name)
    first = (folder / "first" / file_name).read_text(encoding="utf-8")
    return first, (folder / "second" / file_name).read_text(encoding="utf-8")


@pytest.mark.parametrize("file_name", ["cheap_gas.py"])
def test_each_design_sample_generates_parses_and_generates_again_to_an_equal_file(
    tmp_path: Path, file_name: str
) -> None:
    first, second = _write_twice(tmp_path, _SAMPLES[file_name](), file_name)

    assert second == first


@pytest.mark.parametrize("file_name", sorted(_SAMPLES))
def test_every_construct_of_the_grammar_reads_back_to_an_equal_file(
    tmp_path: Path, file_name: str
) -> None:
    first, second = _write_twice(tmp_path, _SAMPLES[file_name](), file_name)

    assert second == first


_CHEAP_GAS = """\
# cheap_gas.py, generated by tz_ps_workflow
from tz_ps_models import NetworkRef
from tz_ps_testing.builtin_step_stand_ins import solve
from tz_ps_testing.workflow_steps import set_fuel_cost
from tz_ps_workflow.steps import load


def cheap_gas(base: NetworkRef) -> None:
    load_output = load(base, id="load")
    cheap_gas_output = set_fuel_cost(load_output, carrier="gas", cost_per_mwh=35.0, id="cheap-gas")
    solve(cheap_gas_output, id="solve")
"""


@pytest.mark.parametrize(
    ("build", "file_name", "expected"),
    [
        (_build_cheap_gas, "cheap_gas.py", _CHEAP_GAS),
    ],
)
def test_the_samples_that_these_tests_edit_are_the_generated_modules(
    tmp_path: Path, build: Callable[[], Workflow], file_name: str, expected: str
) -> None:
    build().write(tmp_path / file_name)

    assert (tmp_path / file_name).read_text(encoding="utf-8") == expected


def _apply_edits(text: str, edits: tuple[tuple[str, str], ...]) -> str:
    for old, new in edits:
        assert text.count(old) == 1, old
        text = text.replace(old, new)
    return text


def _find_line(text: str, part: str) -> int:
    return next(number for number, line in enumerate(text.split("\n"), 1) if part in line)


# A new number, a new step whose import is out of the sorted order, and two comments.
_HAND_EDITS = (
    ("cost_per_mwh=35.0", "cost_per_mwh=40.0"),
    (
        "def cheap_gas(base: NetworkRef) -> None:\n",
        "def cheap_gas(base: NetworkRef) -> None:  # the gas price of 2026\n",
    ),
    (
        "from tz_ps_workflow.steps import load\n",
        "from tz_ps_workflow.steps import load\n"
        "from tz_ps_testing.workflow_steps import calculate_component_count\n",
    ),
    (
        '    solve(cheap_gas_output, id="solve")\n',
        "    # count the generators before the solve\n"
        '    calculate_component_count(cheap_gas_output, "Generator", id="count")\n'
        '    solve(cheap_gas_output, id="solve")\n',
    ),
)


def test_load_module_reads_a_hand_edit_inside_the_grammar_and_warns_about_each_comment(
    tmp_path: Path,
) -> None:
    # Arrange
    for folder in ("edited", "expected"):
        (tmp_path / folder).mkdir()
    edited = _apply_edits(_CHEAP_GAS, _HAND_EDITS)
    (tmp_path / "edited" / "cheap_gas.py").write_text(edited, encoding="utf-8")
    (
        Workflow("cheap-gas")
        .add_variable("base", NetworkRef)
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=40.0)
        .add_step("count", calculate_component_count, Output("cheap-gas"), "Generator")
        .add_step("solve", solve, Output("cheap-gas"))
        .write(tmp_path / "expected" / "cheap_gas.py")
    )

    # Act
    with pytest.warns(UserWarning) as caught:
        workflow = Workflow.load_module(tmp_path / "edited" / "cheap_gas.py")

    # Assert
    workflow.write(tmp_path / "edited" / "cheap_gas.py")
    expected = (tmp_path / "expected" / "cheap_gas.py").read_text(encoding="utf-8")
    assert (tmp_path / "edited" / "cheap_gas.py").read_text(encoding="utf-8") == expected
    assert len(caught) == 1
    message = str(caught[0].message)
    assert f"line {_find_line(edited, 'price of')}: # the gas price of 2026" in message
    assert f"line {_find_line(edited, '# count the')}: # count the generators" in message
    assert "generated by" not in message


_CHEAP_GAS_IN_ANOTHER_LAYOUT = """\
# cheap_gas.py, generated by tz_ps_workflow
from tz_ps_workflow.steps import (
    load,
)
from tz_ps_testing.workflow_steps import set_fuel_cost
from tz_ps_testing.builtin_step_stand_ins import solve
from tz_ps_models import NetworkRef
def cheap_gas(base: NetworkRef)->None:
    load_output=load(base, id='load')
    cheap_gas_output = set_fuel_cost(
        load_output, carrier='ga' "s", cost_per_mwh=3.5e1, id="cheap-gas",
    )
    solve((cheap_gas_output), id="solve")
"""

_OTHER_LAYOUTS: dict[str, tuple[str, str]] = {
    "cheap_gas.py": (_CHEAP_GAS_IN_ANOTHER_LAYOUT, _CHEAP_GAS),
}


@pytest.mark.parametrize("file_name", sorted(_OTHER_LAYOUTS))
def test_load_module_takes_any_layout_of_the_generated_code(tmp_path: Path, file_name: str) -> None:
    layout, expected = _OTHER_LAYOUTS[file_name]
    (tmp_path / file_name).write_text(layout, encoding="utf-8")

    with warnings.catch_warnings():
        warnings.simplefilter("error")
        workflow = Workflow.load_module(tmp_path / file_name)

    workflow.write(tmp_path / file_name)
    assert (tmp_path / file_name).read_text(encoding="utf-8") == expected


@dataclass(frozen=True)
class _Edit:
    """``at`` starts where the refusal points, and is found once in the edited text."""

    sample: str
    old: str
    new: str
    at: str
    more: tuple[tuple[str, str], ...] = ()

    def build_text(self) -> str:
        return _apply_edits(self.sample, ((self.old, self.new), *self.more))


_HEADER = "# cheap_gas.py, generated by tz_ps_workflow\n"
_FIRST_IMPORT = "from tz_ps_models import NetworkRef\n"
_STEPS_IMPORT = "from tz_ps_workflow.steps import load\n"
_DEF = "def cheap_gas(base: NetworkRef) -> None:\n"
_LOAD = '    load_output = load(base, id="load")\n'
_SOLVE = '    solve(cheap_gas_output, id="solve")\n'

_OTHER_PYTHON: dict[str, _Edit] = {
    "no header": _Edit(_CHEAP_GAS, _HEADER, "", _FIRST_IMPORT),
    "another header": _Edit(
        _CHEAP_GAS, _HEADER, "# cheap_gas.py, written by hand\n", "# cheap_gas.py, written"
    ),
    "not Python": _Edit(
        _CHEAP_GAS, _LOAD, '    load_output = load(base, id="load"\n', '(base, id="load"\n'
    ),
    "a module docstring": _Edit(
        _CHEAP_GAS, _FIRST_IMPORT, f'"""Cheap gas."""\n{_FIRST_IMPORT}', '"""Cheap'
    ),
    "a plain import": _Edit(_CHEAP_GAS, _FIRST_IMPORT, f"import os\n{_FIRST_IMPORT}", "import os"),
    "a relative import": _Edit(
        _CHEAP_GAS, _FIRST_IMPORT, f"from . import steps\n{_FIRST_IMPORT}", "from . import"
    ),
    "an import under another name": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import load as fetch\n", "load as"
    ),
    "a star import": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import *\n", "*\n"
    ),
    "a name that the workflow modules do not give": _Edit(
        _CHEAP_GAS, _FIRST_IMPORT, "from tz_ps_models import NetworkRef, VersionId\n", "VersionId"
    ),
    "a function of a step module that is not a step": _Edit(
        _CHEAP_GAS,
        _STEPS_IMPORT,
        "from tz_ps_workflow.steps import get_current_step, load\n",
        "get_current_step,",
        more=((_SOLVE, f'    get_current_step(id="current")\n{_SOLVE}'),),
    ),
    "a module that a step module holds": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import load, math\n", "math"
    ),
    "a name imported twice": _Edit(
        _CHEAP_GAS,
        _STEPS_IMPORT,
        f"{_STEPS_IMPORT}from tz_ps_workflow.steps import load, save\n",
        "load, save",
    ),
    "a statement after the functions": _Edit(_CHEAP_GAS, _SOLVE, f"{_SOLVE}x = 1\n", "x = 1"),
    "a class": _Edit(_CHEAP_GAS, _SOLVE, f"{_SOLVE}\n\nclass Extra:\n    pass\n", "class Extra"),
    "an import after the functions": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        f"{_SOLVE}from tz_ps_workflow.steps import save\n",
        "from tz_ps_workflow.steps import save",
    ),
    "no function": _Edit(_CHEAP_GAS, _CHEAP_GAS.removeprefix(_HEADER), "", "# cheap_gas.py"),
    "an async entry function": _Edit(_CHEAP_GAS, _DEF, f"async {_DEF}", "async def"),
    "a parameter that only a keyword can give": _Edit(
        _CHEAP_GAS, _DEF, "def cheap_gas(*, base: NetworkRef) -> None:\n", "def cheap_gas(*"
    ),
    "a variable with no annotation": _Edit(
        _CHEAP_GAS, _DEF, "def cheap_gas(base: NetworkRef, cost) -> None:\n", "cost) ->"
    ),
    "a variable of a type that is not a name": _Edit(
        _CHEAP_GAS, _DEF, "def cheap_gas(base: NetworkRef | None) -> None:\n", "NetworkRef | None"
    ),
    "a variable of a type that the module does not import": _Edit(
        _CHEAP_GAS, _DEF, "def cheap_gas(base: NetworkRef, fuel: Fuel) -> None:\n", "Fuel)"
    ),
    "a docstring in the entry function": _Edit(
        _CHEAP_GAS, _DEF, f'{_DEF}    """Cheap gas."""\n', '"""Cheap gas."""'
    ),
    "a for loop": _Edit(
        _CHEAP_GAS, _SOLVE, f"    for name in ():\n        pass\n{_SOLVE}", "for name"
    ),
    "a pass beside a step": _Edit(_CHEAP_GAS, _SOLVE, f"    pass\n{_SOLVE}", "pass\n"),
    "a call of a name that the module does not import": _Edit(
        _CHEAP_GAS, _SOLVE, f"    print(base)\n{_SOLVE}", "print(base)"
    ),
    "a call of an imported class": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        f"    NetworkRef(project='Demo', name='x')\n{_SOLVE}",
        "NetworkRef(project",
    ),
    "a step call with no id": _Edit(_CHEAP_GAS, _SOLVE, "    solve(cheap_gas_output)\n", "solve("),
    "an id that is not a string": _Edit(
        _CHEAP_GAS, _SOLVE, "    solve(cheap_gas_output, id=base)\n", "id=base"
    ),
    "a starred argument": _Edit(
        _CHEAP_GAS, _SOLVE, '    solve(*[cheap_gas_output], id="solve")\n', "*["
    ),
    "a double-starred argument": _Edit(
        _CHEAP_GAS, _SOLVE, '    solve(cheap_gas_output, **{"id": "solve"})\n', "**{"
    ),
    "two assignment targets": _Edit(
        _CHEAP_GAS,
        _LOAD,
        '    load_output = other = load(base, id="load")\n',
        "load_output = other",
    ),
    "an annotated assignment": _Edit(
        _CHEAP_GAS,
        _LOAD,
        '    load_output: object = load(base, id="load")\n',
        "load_output: object",
    ),
    "an output name of another step": _Edit(
        _CHEAP_GAS, _LOAD, '    solve_output = load(base, id="load")\n', "solve_output = load"
    ),
    "an f-string": _Edit(_CHEAP_GAS, 'carrier="gas"', 'carrier=f"gas"', 'f"gas"'),
    "a lambda": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=lambda: 35.0", "lambda"),
    "arithmetic": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=30.0 + 5.0", "30.0 + 5.0"),
    "a unary plus": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=+35.0", "+35.0"),
    "an infinite float": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=1e999", "1e999"),
    "a negative infinite float": _Edit(
        _CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=-1e999", "1e999"
    ),
    "a complex number": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=35j", "35j"),
    "bytes": _Edit(_CHEAP_GAS, 'carrier="gas"', 'carrier=b"gas"', 'b"gas"'),
    "a set": _Edit(_CHEAP_GAS, 'carrier="gas"', 'carrier={"gas"}', '{"gas"}'),
    "a dict with a double-starred entry": _Edit(
        _CHEAP_GAS, 'carrier="gas"', "carrier={**{}}", "{}}"
    ),
    "a starred item": _Edit(_CHEAP_GAS, 'carrier="gas"', "carrier=(*(),)", "*()"),
    "an attribute of a variable": _Edit(
        _CHEAP_GAS, _LOAD, '    load_output = load(base.project, id="load")\n', "base.project"
    ),
    "a private field of an output": _Edit(
        _CHEAP_GAS, _SOLVE, '    solve(cheap_gas_output._model, id="solve")\n', "cheap_gas_output._"
    ),
    "a private field after more fields than the recursion limit": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        f'    solve(cheap_gas_output{".x" * 5_000}._model, id="solve")\n',
        "cheap_gas_output.x",
    ),
    "more attributes than the Python parser can nest": _Edit(
        _CHEAP_GAS, _SOLVE, f'    solve(cheap_gas_output{".x" * 100_000}, id="solve")\n', _HEADER
    ),
    "more signs than the Python parser can nest": _Edit(
        _CHEAP_GAS, "cost_per_mwh=35.0", f"cost_per_mwh={'-' * 100_000}35.0", _HEADER
    ),
    "a NetworkRef with a positional argument": _Edit(
        _CHEAP_GAS, _LOAD, '    load_output = load(NetworkRef("Demo"), id="load")\n', 'NetworkRef("'
    ),
    "a NetworkRef that pydantic refuses": _Edit(
        _CHEAP_GAS,
        _LOAD,
        '    load_output = load(NetworkRef(project="Demo"), id="load")\n',
        'NetworkRef(project="Demo")',
    ),
    "a NetworkRef field that is not a string": _Edit(
        _CHEAP_GAS,
        _LOAD,
        '    load_output = load(NetworkRef(project="Demo", name=base), id="load")\n',
        "base), id",
    ),
    "an output name that no later step reads": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        '    solve_output = solve(cheap_gas_output, id="solve")\n',
        "solve_output",
    ),
    "an output that a later step reads and the module does not name": _Edit(
        _CHEAP_GAS, _LOAD, '    load(base, id="load")\n', 'load(base, id="load")'
    ),
    "a decorator": _Edit(_CHEAP_GAS, _DEF, f"@staticmethod\n{_DEF}", "staticmethod"),
    "a return type other than None": _Edit(_CHEAP_GAS, "-> None:", "-> object:", "object:"),
    "an import that the module does not use": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import load, save\n", "save\n"
    ),
    "a second entry function": _Edit(
        _CHEAP_GAS, _SOLVE, f"{_SOLVE}\n\ndef other() -> None:\n    pass\n", "def other"
    ),
    "a name that names nothing": _Edit(_CHEAP_GAS, 'carrier="gas"', "carrier=gas", "gas,"),
    "a member that its Enum does not have": _Edit(
        _CHEAP_GAS,
        'carrier="gas"',
        "carrier=Fuel.WIND",
        "Fuel.WIND",
        more=((_STEPS_IMPORT, f"{_STEPS_IMPORT}from tz_ps_testing.workflow_steps import Fuel\n"),),
    ),
    "a change of two values": _Edit(
        _CHEAP_GAS,
        "cost_per_mwh=35.0",
        "cost_per_mwh=Add(1.0, 2.0)",
        "Add(1.0, 2.0)",
        more=((_STEPS_IMPORT, "from tz_ps_workflow.steps import Add, load\n"),),
    ),
    "a type parameter": _Edit(_CHEAP_GAS, "def cheap_gas(", "def cheap_gas[T](", "T]("),
    "a class that the generator imports from another module": _Edit(
        _CHEAP_GAS, _FIRST_IMPORT, "from tz_ps_workflow.steps import NetworkRef\n", "NetworkRef\n"
    ),
    "an id that is not the last keyword": _Edit(
        _CHEAP_GAS,
        'set_fuel_cost(load_output, carrier="gas", cost_per_mwh=35.0, id="cheap-gas")',
        'set_fuel_cost(load_output, id="cheap-gas", carrier="gas", cost_per_mwh=35.0)',
        'id="cheap-gas", carrier',
    ),
    "a negated name": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=-base", "-base"),
    "a chain of a thousand minus signs": _Edit(
        _CHEAP_GAS, "cost_per_mwh=35.0", f"cost_per_mwh={'-' * 1000}35.0", f"{'-' * 1000}35.0"
    ),
    "a negated bool": _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", "cost_per_mwh=-True", "-True"),
    "a dict key that is not hashable": _Edit(
        _CHEAP_GAS, 'carrier="gas"', "carrier={[1]: 2}", "{[1]: 2}"
    ),
    "a call of a function in a value": _Edit(
        _CHEAP_GAS, "cost_per_mwh=35.0", 'cost_per_mwh=float("35")', 'float("35")'
    ),
    "a NetworkRef with unpacked fields": _Edit(
        _CHEAP_GAS, _LOAD, '    load_output = load(NetworkRef(**{}), id="load")\n', "**{}"
    ),
}


def _find_position(text: str, part: str) -> tuple[int, int]:
    assert text.count(part) == 1, part
    before = text[: text.index(part)]
    return before.count("\n") + 1, len(before) - (before.rfind("\n") + 1) + 1


@pytest.mark.parametrize("case", sorted(_OTHER_PYTHON))
def test_the_parser_refuses_a_module_that_holds_any_other_python_at_its_first_such_part(
    tmp_path: Path, case: str
) -> None:
    edit = _OTHER_PYTHON[case]
    text = edit.build_text()
    (tmp_path / "module.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "module.py")

    position = (refusal.value.line, refusal.value.column)
    assert position == _find_position(text, edit.at), str(refusal.value)
    assert str(refusal.value).startswith(f"line {position[0]}, column {position[1]}: ")


def test_a_refusal_counts_the_column_in_characters(tmp_path: Path) -> None:
    text = _CHEAP_GAS.replace('carrier="gas"', 'carrier="gaz ☃", x=f"z"')
    (tmp_path / "cheap_gas.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "cheap_gas.py")

    assert (refusal.value.line, refusal.value.column) == _find_position(text, 'f"z"')


_CAUSED: dict[str, tuple[_Edit, type[Exception]]] = {
    "a value of the wrong type": (
        _Edit(_CHEAP_GAS, "cost_per_mwh=35.0", 'cost_per_mwh="35"', "set_fuel_cost(load_output"),
        TypeMismatchError,
    ),
    "a keyword that the step does not take": (
        _Edit(_CHEAP_GAS, 'carrier="gas"', 'fuel="gas"', "set_fuel_cost(load_output"),
        UnknownArgumentError,
    ),
    "a malformed step id": (
        _Edit(_CHEAP_GAS, 'id="solve"', 'id="Solve"', "solve(cheap_gas_output"),
        MalformedNameError,
    ),
    "a malformed workflow name": (
        _Edit(_CHEAP_GAS, "def cheap_gas(", "def Cheap_gas(", "def Cheap_gas"),
        MalformedNameError,
    ),
    "a dict key that is not hashable": (
        _OTHER_PYTHON["a dict key that is not hashable"],
        TypeError,
    ),
    "a NetworkRef that pydantic refuses": (
        _OTHER_PYTHON["a NetworkRef that pydantic refuses"],
        ValidationError,
    ),
}


@pytest.mark.parametrize("case", sorted(_CAUSED))
def test_a_part_that_the_builder_or_pydantic_refuses_is_refused_at_it_with_that_error_as_cause(
    tmp_path: Path, case: str
) -> None:
    edit, cause = _CAUSED[case]
    text = edit.build_text()
    (tmp_path / "module.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "module.py")

    assert (refusal.value.line, refusal.value.column) == _find_position(text, edit.at)
    assert type(refusal.value.__cause__) is cause


_TWO_PARTS: dict[str, _Edit] = {
    "a type parameter before a call": _Edit(
        _CHEAP_GAS,
        "def cheap_gas(",
        "def cheap_gas[T](",
        "T](",
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "a return type before a call": _Edit(
        _CHEAP_GAS,
        "-> None:",
        "-> object:",
        "object:",
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "an unused import before a call": _Edit(
        _CHEAP_GAS,
        _STEPS_IMPORT,
        "from tz_ps_workflow.steps import load, save\n",
        "save\n",
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "a decorator before a call": _Edit(
        _CHEAP_GAS,
        _DEF,
        f"@staticmethod\n{_DEF}",
        "staticmethod",
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "an output with no name before a call": _Edit(
        _CHEAP_GAS,
        _LOAD,
        '    load(base, id="load")\n',
        'load(base, id="load")',
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "a builder refusal before a call": _Edit(
        _CHEAP_GAS,
        "cost_per_mwh=35.0",
        'cost_per_mwh="35"',
        "set_fuel_cost(load_output",
        more=((_SOLVE, f"    print(base)\n{_SOLVE}"),),
    ),
    "a call before a class": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        f"{_SOLVE}\n\nclass Extra:\n    pass\n",
        "print(base)",
        more=((_LOAD, f"    print(base)\n{_LOAD}"),),
    ),
    "an output name before a value in its call": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        '    solve_output = solve(cheap_gas_output, lambda: 1, id="solve")\n',
        "solve_output",
    ),
}


@pytest.mark.parametrize("case", sorted(_TWO_PARTS))
def test_the_parser_refuses_the_first_of_two_parts_outside_the_grammar(
    tmp_path: Path, case: str
) -> None:
    edit = _TWO_PARTS[case]
    text = edit.build_text()
    (tmp_path / "module.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "module.py")

    assert (refusal.value.line, refusal.value.column) == _find_position(text, edit.at)


@pytest.mark.parametrize(
    "text",
    [
        _CHEAP_GAS.replace("def cheap", "\r\r\rdef cheap"),
        _CHEAP_GAS.replace("def cheap", "\r\r\rdef cheap").replace(
            "solve(cheap_gas_output", "print(cheap_gas_output"
        ),
    ],
    ids=["carriage-returns", "carriage-returns-and-a-call"],
)
def test_a_carriage_return_is_refused_at_its_place(text: str) -> None:
    with pytest.raises(NotGeneratedCodeError) as refusal:
        parse_module_text(text)

    assert (refusal.value.line, refusal.value.column) == _find_position(text, "\r\r\rdef")


_COST_STEPS = """\
from tz_ps_composer import Network
from tz_ps_workflow import step


@step(name="{package}.{function}", version=1)
def {function}(net: Network, cost_per_mwh: float) -> Network:
    return net
"""

_COSTS = """\
# costs.py, generated by tz_ps_workflow
from announced_costs.steps import set_cost
from tz_ps_models import NetworkRef
from tz_ps_workflow.steps import load


def costs(base: NetworkRef) -> None:
    load_output = load(base, id="load")
    set_cost(load_output, cost_per_mwh=1.0, id="cost")
"""


def _install_cost_steps(install_step_package: _InstallStepPackage, source: str) -> None:
    install_step_package(
        "cost-steps",
        {
            "announced_costs.steps": source,
            "unannounced_costs.steps": _COST_STEPS.format(
                package="unannounced", function="set_other_cost"
            ),
        },
        {"costs": "announced_costs.steps"},
    )


def test_the_parser_refuses_an_import_of_a_function_that_no_entry_point_announces_and_imports_no_module_first(  # noqa: E501
    tmp_path: Path, install_step_package: _InstallStepPackage
) -> None:
    # Arrange
    _install_cost_steps(
        install_step_package, _COST_STEPS.format(package="announced", function="set_cost")
    )
    text = _COSTS.replace(
        _STEPS_IMPORT, f"{_STEPS_IMPORT}from unannounced_costs.steps import set_other_cost\n"
    )
    (tmp_path / "costs.py").write_text(text, encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError, match="unannounced_costs.steps") as refusal:
        Workflow.load_module(tmp_path / "costs.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == (5, 1)
    assert "tz_ps_workflow.steps entry point" in str(refusal.value)
    assert "announced_costs" not in sys.modules
    assert "unannounced_costs" not in sys.modules


_CHAIN_STEPS = """\
from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from tz_ps_composer import Network
from tz_ps_workflow import step


class Chain(BaseModel):
    model_config = ConfigDict(frozen=True)
    link: Chain
    cost_per_mwh: float


@step(name="chained.build_chain", version=1)
def build_chain(net: Network) -> Chain:
    return Chain.model_construct()


@step(name="chained.set_cost", version=1)
def set_cost(net: Network, cost_per_mwh: float) -> Network:
    return net
"""

_CHAINED = """\
# chained.py, generated by tz_ps_workflow
from chained_steps.steps import build_chain, set_cost
from tz_ps_models import NetworkRef
from tz_ps_workflow.steps import load


def chained(base: NetworkRef) -> None:
    load_output = load(base, id="load")
    chain_output = build_chain(load_output, id="chain")
    set_cost(load_output, cost_per_mwh=chain_output{links}.cost_per_mwh, id="cost")
"""


def test_a_field_path_deeper_than_the_comparison_can_walk_is_refused_at_the_module_start(
    tmp_path: Path, install_step_package: _InstallStepPackage
) -> None:
    # Arrange
    install_step_package(
        "chained-steps", {"chained_steps.steps": _CHAIN_STEPS}, {"chained": "chained_steps.steps"}
    )
    text = _CHAINED.format(links=".link" * 2_000)
    (tmp_path / "chained.py").write_text(text, encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError, match="nests deeper") as refusal:
        Workflow.load_module(tmp_path / "chained.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == (1, 1)
    assert isinstance(refusal.value.__cause__, RecursionError)


def test_a_step_of_a_package_that_its_entry_point_announces_reads_back(
    tmp_path: Path, install_step_package: _InstallStepPackage
) -> None:
    _install_cost_steps(
        install_step_package, _COST_STEPS.format(package="announced", function="set_cost")
    )
    (tmp_path / "costs.py").write_text(_COSTS, encoding="utf-8")

    Workflow.load_module(tmp_path / "costs.py").write(tmp_path / "costs.py")

    assert (tmp_path / "costs.py").read_text(encoding="utf-8") == _COSTS


def test_an_import_from_a_step_module_that_failed_to_import_raises_its_cause(
    tmp_path: Path, install_step_package: _InstallStepPackage
) -> None:
    _install_cost_steps(install_step_package, 'raise RuntimeError("the cost table is missing")\n')
    (tmp_path / "costs.py").write_text(_COSTS, encoding="utf-8")

    with pytest.raises(StepPackageBrokenError, match="the cost table is missing"):
        Workflow.load_module(tmp_path / "costs.py")
