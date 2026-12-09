from __future__ import annotations

import random
import sys
import warnings
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_models import NetworkRef, VersionId
from tz_ps_testing.workflow_runs import (
    WIND_MW,
    build_cut_gas_workflow,
    build_fixed_passes_workflow,
    build_three_valued_workflow,
)
from tz_ps_testing.workflow_steps import (
    Fuel,
    Retirement,
    build_estimate,
    calculate_component_count,
    list_component_names,
    remove_components,
    set_carrier,
    set_component_values,
    set_description,
    set_fuel_cost,
)
from tz_ps_workflow import (
    All,
    Any,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    MalformedNameError,
    MissingStopConditionError,
    Not,
    NotEqual,
    NotGeneratedCodeError,
    OnLimit,
    Output,
    Previous,
    StepPackageBrokenError,
    TypeMismatchError,
    UnknownArgumentError,
    UnknownFrameworkError,
    UnsupportedVariableTypeError,
    Var,
    Workflow,
)
from tz_ps_workflow._arguments import build_written_call
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._module_parser import parse_module_text
from tz_ps_workflow._references import Reference
from tz_ps_workflow.graph import (
    ConditionStep,
    FinishCheck,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    Set,
    calculate,
    check_predicate,
    load,
    save,
    solve,
    update_component,
    update_constraint,
)

_InstallStepPackage = Callable[..., None]

# Python's default; jedi, which a notebook test loads, raises it to 3000 for its whole worker.
_DEFAULT_RECURSION_LIMIT = 1000


@pytest.fixture(autouse=True)
def _pin_the_default_recursion_limit() -> Iterator[None]:
    held = sys.getrecursionlimit()
    sys.setrecursionlimit(_DEFAULT_RECURSION_LIMIT)
    yield
    sys.setrecursionlimit(held)


def _build_raise_gas_loop(max_passes: int = 10) -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=max_passes)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    component_type="Generator",
                    name="gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
    )


def _build_raise_gas() -> Workflow:
    return _build_raise_gas_loop().add_step("save", save, as_new_version_of=Var("base"))


def _build_cheap_gas() -> Workflow:
    return (
        Workflow("cheap-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=35.0)
        .add_step("solve", solve)
    )


def _build_network_variables() -> Workflow:
    """Two frameworks, a fixed version as a default, and a network variable that a pass
    reads."""
    pinned = NetworkRef(project="Demo", name="one-bus", version_id=VersionId("v3"))
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("keep", save, Output("solve").network, as_new_version_of=Var("base"))
        .add_step("cheaper", set_fuel_cost, LoopInput(), carrier="gas", cost_per_mwh=30.0)
    )
    return (
        Workflow("network-variables")
        .add_network_variable("base", framework="pypsa", default=pinned)
        .add_network_variable("other", framework="calliope", default=pinned)
        .add_step("load", load, Var("base"))
        .add_loop_until("cheaper-loop", max_passes=3, body=body)
        .add_step("load-other", load, Var("other"))
    )


def _build_cap_gas() -> Branch:
    return Branch().add_step("cap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=50.0)


def _build_price_check() -> Workflow:
    return (
        Workflow("price-check")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_price", float)
        .add_step("load", load, Var("base"))
        .add_condition(
            "if-expensive", Var("gas_price") > 50.0, then=_build_cap_gas(), otherwise=Branch()
        )
        .add_step("solve", solve)
    )


def _build_strict_check() -> Workflow:
    return (
        Workflow("strict-check")
        .add_network_variable("base", framework="pypsa")
        .add_variable("max_cost", float, default=100.0)
        .add_variable("fuel", Fuel, default=Fuel.GAS)
        .add_step("load", load, Var("base"))
        .add_step("estimate", build_estimate)
        .add_condition(
            "if-dear",
            All(
                Output("estimate").objective > Var("max_cost"),
                Any(Not(Output("estimate").is_feasible), Equal(Var("fuel"), Fuel.COAL)),
                NotEqual(Var("max_cost"), 0.0),
                All(Not(Not(Var("max_cost") <= 2.0)), Var("max_cost") > 0.5),
            ),
            then=Branch().add_step(
                "cheaper",
                set_fuel_cost,
                Output("estimate").network,
                carrier="gas",
                cost_per_mwh=20.0,
            ),
            otherwise=Branch().add_step(
                "same",
                set_fuel_cost,
                Output("estimate").network,
                carrier="gas",
                cost_per_mwh=35.0,
            ),
        )
    )


def _build_nested_conditions() -> Workflow:
    inner = Branch().add_condition(
        "if-expensive", Var("gas_price") >= 50.0, then=_build_cap_gas(), otherwise=Branch()
    )
    two_steps = (
        Branch()
        .add_step("cheap", set_fuel_cost, Output("load"), carrier="gas", cost_per_mwh=1.0)
        .add_step("last", calculate_component_count, component_type="Link")
    )
    return (
        Workflow("nested")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_price", float)
        .add_variable("is_strict", bool)
        .add_step("load", load, Var("base"))
        .add_condition("if-strict", Var("is_strict"), then=inner, otherwise=Branch())
        .add_step("solve", solve)
        .add_condition(
            "if-loose",
            Not(Var("is_strict")),
            then=Branch().add_step("again", build_estimate, Output("load")),
            otherwise=Branch().add_step("other", build_estimate, Output("if-strict")),
        )
        .add_condition(
            "if-many",
            Output("if-loose").objective < 3.0,
            then=Branch().add_step(
                "first", calculate_component_count, Output("load"), component_type="Generator"
            ),
            otherwise=two_steps,
        )
    )


def _build_raise(p_nom: object) -> LoopBody:
    return LoopBody().add_step(
        "raise", update_component, component_type="Generator", name="gas", p_nom=p_nom
    )


def _build_nested_loops() -> Workflow:
    inner = _build_raise(Add(Var("step_mw"))).set_finished_when(
        Var("step_mw") > 50.0, value=Output("raise")
    )
    outer = (
        LoopBody()
        .add_loop_until("inner", max_passes=4, body=inner)
        .add_step("cheaper", set_fuel_cost, carrier="gas", cost_per_mwh=Var("cost"))
        .set_finished_when(Var("cost") < 1.0, value=Output("cheaper"))
    )
    return (
        Workflow("nested-loops")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("cost", float, default=5.0)
        .add_step("load", load, Var("base"))
        .add_loop_until("outer", max_passes=3, body=outer)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_loop_in_a_branch() -> Workflow:
    body = _build_raise(Set(30.0)).set_finished_when(Var("is_short"), value=Output("raise"))
    return (
        Workflow("loop-in-a-branch")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_short", bool)
        .add_step("load", load, Var("base"))
        .add_condition(
            "if-short",
            Var("is_short"),
            then=Branch().add_loop_until("raise-loop", max_passes=5, body=body),
            otherwise=Branch(),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_condition_in_a_body() -> Workflow:
    raise_when_short = Branch().add_step(
        "raise", update_component, component_type="Generator", name="gas", p_nom=Add(Var("step_mw"))
    )
    body = (
        LoopBody()
        .add_condition("if-short", Var("is_short"), then=raise_when_short, otherwise=Branch())
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "gas",
            check_predicate,
            Output("if-short"),
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
    )
    return (
        Workflow("condition-in-a-body")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_short", bool)
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
        .add_loop_until("raise-loop", max_passes=5, body=body)
    )


def _build_keep_going() -> Workflow:
    body = _build_raise(Scale(Var("factor"))).set_finished_when(
        Var("factor") > 2.0, value=Output("raise")
    )
    wait = LoopBody().set_finished_when(Var("factor") > 1.0, value=LoopInput())
    return (
        Workflow("keep-going")
        .add_network_variable("base", framework="pypsa")
        .add_variable("factor", float, default=1.5)
        .add_step("load", load, Var("base"))
        .add_loop_until("raise-loop", body=body, max_passes=3, on_limit=OnLimit.CONTINUE)
        .add_condition(
            "if-converged",
            Output("raise-loop").is_converged,
            then=Branch().add_step(
                "save", save, Output("raise-loop").value, as_new_version_of=Var("base")
            ),
            otherwise=Branch().add_step(
                "save-apart",
                save,
                Output("raise-loop").value,
                as_new_network=NetworkRef(project="Demo", name="not-converged"),
            ),
        )
        .add_loop_until("wait", body=wait, max_passes=2)
    )


def _build_model_loop() -> Workflow:
    wait = LoopBody().set_finished_when(Var("is_done"), value=LoopInput())
    return (
        Workflow("model-loop")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_loop_until("wait", body=wait, max_passes=2)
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
    [],
    ["gas"],
    [1, 2.5, "x"],
    {},
    {"gas": 1.0, "coal": [1, 2]},
    {1: None, "a": True},
    Fuel.COAL,
    [Fuel.GAS, [Fuel.COAL]],
    NetworkRef(project="Demo", name="short-of-supply"),
    NetworkRef(project="Demo", name="short-of-supply", version_id=VersionId("v-1")),
    ComponentId(component_type="Generator", name="gas"),
    Retirement(components=[]),
    Retirement(components=[ComponentId(component_type="Generator", name="coal-1")], fuel=Fuel.GAS),
    ["a value long enough that its list does not fit on the line of its call, with room"],
    {"k" * 100: [f"item-{number:02d}" for number in range(12)]},
)


def _build_plain_values() -> Workflow:
    workflow = Workflow("plain-values").add_network_variable("base", framework="pypsa")
    workflow.add_step("load", load, Var("base"))
    for number, value in enumerate(_PLAIN_VALUES, start=1):
        workflow.add_step(f"value-{number}", set_description, description=value)
    return workflow


def _build_retire_coal() -> Workflow:
    return (
        Workflow("retire-coal-and-raise-the-cost-of-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_cost_per_mwh", float, default=50.0)
        .add_variable("fuel", Fuel, default=Fuel.GAS)
        .add_variable("title", str, default="Coal retired")
        .add_step("load", load, Var("base"))
        .add_step("retire", remove_components, Output("load"), "Generator", "coal-1", "coal-2")
        .add_step("recarry", set_carrier, generators=["a", "b"], carrier=Fuel.GAS)
        .add_step(
            "raise-gas",
            set_component_values,
            component_type="Generator",
            name="gas-plant-1",
            carrier=Var("fuel"),
            marginal_cost=Var("gas_cost_per_mwh"),
        )
        .add_step("count", calculate_component_count, Output("load"), component_type="Generator")
        .add_step(
            "change",
            update_component,
            Output("raise-gas"),
            component_type="Generator",
            name="gas-plant-2",
            carrier=Set(Var("title")),
            marginal_cost=Add(-5.0),
            p_max_pu=Scale(0.5),
            p_nom=Set(None),
        )
        .add_step("save", save, as_new_version_of=Var("base"), title=Var("title"))
    )


def _build_right_brackets() -> Workflow:
    """A subtraction right of a subtraction and a division right of a division, each of which
    keeps its brackets."""
    wind = Output("wind-mw")
    tolerance = Var("tolerance")
    test = All(
        tolerance - (wind - Previous(wind)) < tolerance,
        wind / (tolerance / Previous(wind)) > 1.0,
    )
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
        .set_finished_when(test, value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )
    return (
        Workflow("right-brackets")
        .add_network_variable("base", framework="pypsa")
        .add_variable("tolerance", float, default=0.01)
        .add_step("load", load, Var("base"))
        .add_loop_until("cut-loop", body=body, max_passes=3)
    )


def _build_output_suffix() -> Workflow:
    """A step id that ends in -output: its read of the pass before generates the local
    ``previous_wind_mw_output``, which the ``_output`` suffix would read as another step."""
    wind = Output("wind-mw-output")
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw-output", calculate, Output("solve").network, expression=WIND_MW)
        .set_finished_when(wind - Previous(wind) < 1.0, value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )
    return (
        Workflow("output-suffix")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("cut-loop", body=body, max_passes=3)
    )


_LONG_NAME = (
    "a-workflow-with-a-name-so-long-that-its-entry-function-cannot-fit-on-one-line-of-the-module"
)

_SAMPLES: dict[str, Callable[[], Workflow]] = {
    "raise_gas.py": _build_raise_gas,
    "cheap_gas.py": _build_cheap_gas,
    "price_check.py": _build_price_check,
    "strict_check.py": _build_strict_check,
    "nested.py": _build_nested_conditions,
    "nested_loops.py": _build_nested_loops,
    "loop_in_a_branch.py": _build_loop_in_a_branch,
    "condition_in_a_body.py": _build_condition_in_a_body,
    "keep_going.py": _build_keep_going,
    "model_loop.py": _build_model_loop,
    "plain_values.py": _build_plain_values,
    "retire_coal.py": _build_retire_coal,
    "cut_gas.py": build_cut_gas_workflow,
    "fixed_passes.py": build_fixed_passes_workflow,
    "three_valued.py": build_three_valued_workflow,
    "right_brackets.py": _build_right_brackets,
    "network_variables.py": _build_network_variables,
    "output_suffix.py": _build_output_suffix,
    "empty.py": lambda: Workflow("empty"),
    "long_name.py": lambda: Workflow(_LONG_NAME).add_network_variable("base", framework="pypsa"),
}


def _write_twice(folder: Path, workflow: Workflow, file_name: str) -> tuple[str, str]:
    (folder / "first").mkdir(parents=True)
    (folder / "second").mkdir()
    workflow.write(folder / "first" / file_name)
    Workflow.load_module(folder / "first" / file_name).write(folder / "second" / file_name)
    first = (folder / "first" / file_name).read_text(encoding="utf-8")
    return first, (folder / "second" / file_name).read_text(encoding="utf-8")


@pytest.mark.parametrize("file_name", ["raise_gas.py", "cheap_gas.py", "price_check.py"])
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


def _build_written_graph(graph: WorkflowGraph) -> WorkflowGraph:
    """The graph with each call in the one form that the generator writes, because the text
    cannot carry which arguments the fluent call gave by position."""
    return replace(graph, steps=_build_written_steps(graph.steps))


def _build_written_steps(steps: tuple[Step, ...]) -> tuple[Step, ...]:
    return tuple(_build_written_step(step) for step in steps)


def _build_written_body(body: tuple[Step | FinishCheck, ...]) -> tuple[Step | FinishCheck, ...]:
    return tuple(
        item if isinstance(item, FinishCheck) else _build_written_step(item) for item in body
    )


def _build_written_step(step: Step) -> Step:
    if isinstance(step, StepCall):
        written = build_written_call(step)
        return replace(step, arguments=written.positional, keywords=written.keywords)
    if isinstance(step, ConditionStep):
        return replace(
            step,
            then=_build_written_steps(step.then),
            otherwise=_build_written_steps(step.otherwise),
        )
    if isinstance(step, LoopStep):
        return replace(step, body=_build_written_body(step.body))
    return step


@pytest.mark.parametrize("file_name", sorted(_SAMPLES))
def test_every_construct_of_the_grammar_reads_back_to_the_graph_that_it_was_written_from(
    file_name: str,
) -> None:
    """Two graphs can generate the same file, such as ``a - (b - c)`` and ``a - b - c`` when
    the brackets are lost."""
    graph = _SAMPLES[file_name]()._graph

    parsed = parse_module_text(build_module_text(graph, file_name))

    assert parsed.graph == _build_written_graph(graph)


_FLAGS = (Var("is_strict"), Var("is_late"), Output("estimate").is_feasible)


def _build_random_leaf(chooser: random.Random) -> Condition | Reference:
    leaves: list[Condition | Reference] = [
        *_FLAGS,
        Output("estimate").objective < chooser.choice([2.5, -1, 10**12]),
        chooser.choice([1.0, 3]) >= Var("year"),
        Equal(Var("label"), chooser.choice(["x", "a label long enough to matter in the layout"])),
        NotEqual(["gas", "coal"][: chooser.randint(0, 2)], Output("names")),
    ]
    return chooser.choice(leaves)


def _build_random_condition(chooser: random.Random, depth: int) -> Condition | Reference:
    if depth >= 4 or chooser.random() < 0.3:
        return _build_random_leaf(chooser)
    kind = chooser.choice(["all", "any", "not"])
    if kind == "not":
        return Not(_build_random_condition(chooser, depth + 1))
    joined = [_build_random_condition(chooser, depth + 1) for _ in range(chooser.randint(2, 3))]
    return All(*joined) if kind == "all" else Any(*joined)


def _build_random_workflow(chooser: random.Random, number: int) -> Workflow:
    return (
        Workflow(f"random-{number}")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_strict", bool, default=False)
        .add_variable("is_late", bool, default=False)
        .add_variable("year", int, default=2030)
        .add_variable("label", str, default="low")
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, component_type="Generator")
        .add_step("estimate", build_estimate, Output("load"))
        .add_condition(
            "if-random", _build_random_condition(chooser, 0), then=Branch(), otherwise=Branch()
        )
    )


def test_random_conditions_read_back_to_an_equal_file(tmp_path: Path) -> None:
    chooser = random.Random(5)
    for number in range(150):
        workflow = _build_random_workflow(chooser, number)

        first, second = _write_twice(tmp_path / str(number), workflow, "random.py")

        assert second == first


_RAISE_GAS = """\
# raise_gas.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, NextPass, OfFramework, loop_until
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)


def raise_gas(
    base: Annotated[NetworkRef, OfFramework("pypsa")],
    step_mw: float = 20.0,
    max_passes: int = 10,
) -> None:
    load_output = load(base, id="load")
    check_gas_output = check_predicate(
        load_output,
        has_component=ComponentId(component_type="Generator", name="gas"),
        id="check-gas",
    )
    raise_loop_output = loop_until(
        raise_loop_pass,
        start=check_gas_output,
        max_passes=max_passes,
        id="raise-loop",
        step_mw=step_mw,
    )
    save(raise_loop_output, as_new_version_of=base, id="save")


def raise_loop_pass(loop_input: Network, step_mw: float) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")
    if solve_output.is_feasible:
        return Finished(solve_output.network)
    raise_output = update_component(
        loop_input,
        component_type="Generator",
        name="gas",
        p_nom=Add(step_mw),
        id="raise",
    )
    return NextPass(raise_output)
"""

_CHEAP_GAS = """\
# cheap_gas.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import set_fuel_cost
from tz_ps_workflow import OfFramework
from tz_ps_workflow.steps import load, solve


def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:
    load_output = load(base, id="load")
    cheap_gas_output = set_fuel_cost(load_output, carrier="gas", cost_per_mwh=35.0, id="cheap-gas")
    solve(cheap_gas_output, id="solve")
"""

_PRICE_CHECK = """\
# price_check.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import set_fuel_cost
from tz_ps_workflow import OfFramework
from tz_ps_workflow.steps import load, solve


def price_check(base: Annotated[NetworkRef, OfFramework("pypsa")], gas_price: float) -> None:
    load_output = load(base, id="load")
    if gas_price > 50.0:
        if_expensive_output = set_fuel_cost(
            load_output,
            carrier="gas",
            cost_per_mwh=50.0,
            id="cap-gas",
        )
    else:
        if_expensive_output = load_output
    solve(if_expensive_output, id="solve")
"""


_CUT_GAS = """\
# cut_gas.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, LoopPass, NextPass, OfFramework, loop_until
from tz_ps_workflow.steps import (
    Scale,
    add_constraint,
    calculate,
    load,
    remove_constraint,
    save,
    solve,
    update_constraint,
)


def cut_gas(
    base: Annotated[NetworkRef, OfFramework("pypsa")],
    cut: float = 0.5,
    tolerance: float = 0.01,
    max_passes: int = 10,
) -> None:
    load_output = load(base, id="load")
    add_cap_output = add_constraint(
        load_output,
        name="gas-cap",
        expression='sum(Generator[carrier="gas"].p) <= 1800',
        id="add-cap",
    )
    cut_loop_output = loop_until(
        cut_loop_pass,
        start=add_cap_output,
        max_passes=max_passes,
        id="cut-loop",
        cut=cut,
        tolerance=tolerance,
    )
    calculate(
        cut_loop_output,
        expression='sum(Generator[carrier="gas"].p) / sum(Load.p_set)',
        id="gas-share",
    )
    uncap_output = remove_constraint(cut_loop_output, name="gas-cap", id="uncap")
    save(uncap_output, as_new_version_of=base, id="save-uncapped")


def cut_loop_pass(
    loop_input: Network,
    current_pass: LoopPass,
    cut: float,
    tolerance: float,
) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, id="solve")
    wind_mw_output = calculate(
        solve_output.network,
        expression='sum(Generator[carrier="wind"].p_nom)',
        id="wind-mw",
    )
    previous_wind_mw = current_pass.previous("wind-mw")
    if abs(wind_mw_output - previous_wind_mw) / previous_wind_mw < tolerance:
        return Finished(solve_output.network)
    lower_output = update_constraint(loop_input, name="gas-cap", bound=Scale(cut), id="lower")
    return NextPass(lower_output)
"""

_THREE_VALUED = """\
# three_valued.py, generated by tz_ps_workflow
from typing import Annotated

from tz_ps_conductor import Network
from tz_ps_models import NetworkRef
from tz_ps_workflow import Finished, LoopPass, NextPass, OfFramework, loop_until
from tz_ps_workflow.steps import Scale, calculate, load, solve, update_constraint
from tz_ps_workflow.three_valued import All, Any, Not


def three_valued(
    base: Annotated[NetworkRef, OfFramework("pypsa")],
    tolerance: float = 0.01,
    passes: int = 3,
) -> None:
    load_output = load(base, id="load")
    loop_until(
        cut_loop_pass,
        start=load_output,
        max_passes=10,
        id="cut-loop",
        tolerance=tolerance,
        passes=passes,
    )


def cut_loop_pass(
    loop_input: Network,
    current_pass: LoopPass,
    tolerance: float,
    passes: int,
) -> Finished[Network] | NextPass[Network]:
    solve_output = solve(loop_input, id="solve")
    wind_mw_output = calculate(
        solve_output.network,
        expression='sum(Generator[carrier="wind"].p_nom)',
        id="wind-mw",
    )
    previous_wind_mw = current_pass.previous("wind-mw")
    previous_solve_is_feasible = current_pass.previous("solve", "is_feasible")
    if Any(
        lambda: All(
            lambda: Not((wind_mw_output - previous_wind_mw) / (previous_wind_mw - 1.0) > tolerance),
            lambda: previous_solve_is_feasible != solve_output.is_feasible,
        ),
        lambda: current_pass.number >= passes,
    ):
        return Finished(solve_output.network)
    lower_output = update_constraint(loop_input, name="gas-cap", bound=Scale(0.5), id="lower")
    return NextPass(lower_output)
"""


@pytest.mark.parametrize(
    ("build", "file_name", "expected"),
    [
        (_build_raise_gas, "raise_gas.py", _RAISE_GAS),
        (_build_cheap_gas, "cheap_gas.py", _CHEAP_GAS),
        (_build_price_check, "price_check.py", _PRICE_CHECK),
        (build_cut_gas_workflow, "cut_gas.py", _CUT_GAS),
        (build_three_valued_workflow, "three_valued.py", _THREE_VALUED),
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
        'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:\n',
        'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:  # 2026\n',
    ),
    (
        "from tz_ps_workflow.steps import load, solve\n",
        "from tz_ps_workflow.steps import load, solve\n"
        "from tz_ps_testing.workflow_steps import calculate_component_count\n",
    ),
    (
        '    solve(cheap_gas_output, id="solve")\n',
        "    # count the generators before the solve\n"
        '    calculate_component_count(cheap_gas_output, component_type="Generator", id="count")\n'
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
        .add_network_variable("base", framework="pypsa")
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
    assert f"line {_find_line(edited, '# 2026')}: # 2026" in message
    assert f"line {_find_line(edited, '# count the')}: # count the generators" in message
    assert "generated by" not in message


_CHEAP_GAS_IN_ANOTHER_LAYOUT = """\
# cheap_gas.py, generated by tz_ps_workflow
from tz_ps_workflow.steps import (
    load,
)
from tz_ps_testing.workflow_steps import set_fuel_cost
from tz_ps_workflow.steps import solve
from tz_ps_workflow import OfFramework
from tz_ps_models import NetworkRef
from typing import Annotated
def cheap_gas(base: Annotated[
    NetworkRef, OfFramework('pypsa'),
])->None:
    load_output=load(base, id='load')
    cheap_gas_output = set_fuel_cost(
        load_output, carrier='ga' "s", cost_per_mwh=3.5e1, id="cheap-gas",
    )
    solve((cheap_gas_output), id="solve")
"""

_RAISE_GAS_IN_ANOTHER_LAYOUT = """\
# raise_gas.py, generated by tz_ps_workflow
from tz_ps_workflow.steps import (
    save,
    load,
)
from tz_ps_workflow.steps import Add, update_component, check_predicate, ComponentId
from tz_ps_workflow import loop_until, Finished, NextPass, OfFramework
from tz_ps_workflow.steps import solve, OnInfeasible
from typing import Annotated
from tz_ps_models import NetworkRef
from tz_ps_conductor import Network
def raise_gas(base: Annotated[NetworkRef, OfFramework("py" 'psa')], step_mw: float=2e1,
              max_passes: int=10)->None:
    load_output=load(base, id='load')
    check_gas_output = check_predicate(
        load_output, has_component=ComponentId(
            component_type='Generator', name="gas"), id="check-gas",
    )
    raise_loop_output = loop_until(raise_loop_pass, start=check_gas_output,
                                   max_passes=max_passes, id="raise-loop", step_mw=step_mw)
    save(raise_loop_output, as_new_version_of=base, id="save")
def raise_loop_pass(loop_input: Network,
                    step_mw: float) -> (Finished[Network] | NextPass[Network]):
    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")
    if (solve_output.is_feasible):
        return Finished((solve_output.network))
    raise_output = update_component(
        loop_input, component_type="Gene" "rator", name="gas", p_nom=Add(step_mw), id="raise")
    return NextPass(raise_output)
"""


_OTHER_LAYOUTS: dict[str, tuple[str, str]] = {
    "cheap_gas.py": (_CHEAP_GAS_IN_ANOTHER_LAYOUT, _CHEAP_GAS),
    "raise_gas.py": (_RAISE_GAS_IN_ANOTHER_LAYOUT, _RAISE_GAS),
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
    """``at`` starts where the refusal points, and is found once in the edited text. ``says`` is
    a part of the refusal's message, for a part that the comparison with the generated module
    also refuses at the same place."""

    sample: str
    old: str
    new: str
    at: str
    more: tuple[tuple[str, str], ...] = ()
    says: str = ""

    def build_text(self) -> str:
        return _apply_edits(self.sample, ((self.old, self.new), *self.more))


_HEADER = "# cheap_gas.py, generated by tz_ps_workflow\n"
_FIRST_IMPORT = "from typing import Annotated\n"
_NETWORK_REF_IMPORT = "from tz_ps_models import NetworkRef\n"
_STEPS_IMPORT = "from tz_ps_workflow.steps import load, solve\n"
_DEF = 'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:\n'
_ANNOTATION = 'Annotated[NetworkRef, OfFramework("pypsa")]'
_LOAD = '    load_output = load(base, id="load")\n'
_SOLVE = '    solve(cheap_gas_output, id="solve")\n'
_TEST = "    if gas_price > 50.0:\n"
_OTHERWISE = "    else:\n        if_expensive_output = load_output\n"
_PASS_DEF = "def raise_loop_pass(loop_input: Network, step_mw: float)"
_RECURSION_LIMITS = [1_000, 3_000, 10_000]
_PAST_THE_RECURSION_LIMIT = 2_000
"""Above Python's default recursion limit of 1,000, and below the 3,000 levels that
``ast.parse`` builds on Windows in CPython 3.13 (``Py_C_RECURSION_LIMIT``): past that, the
module fails to parse at all."""
_SAVE = '    save(raise_loop_output, as_new_version_of=base, id="save")\n'

_GAS_COMPONENT_ID = 'has_component=ComponentId(component_type="Generator", name="gas")'

_ENTRY_FUNCTION = _RAISE_GAS[
    _RAISE_GAS.index("def raise_gas(") : _RAISE_GAS.index("def raise_loop_")
]
_PASS_FUNCTION = _RAISE_GAS[_RAISE_GAS.index("def raise_loop_pass(") :]
_SOLVE_AND_STOP = (
    '    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")\n'
    "    if solve_output.is_feasible:\n"
    "        return Finished(solve_output.network)\n"
)

_OTHER_PYTHON: dict[str, _Edit] = {
    "a network type of three parts": _Edit(
        _CHEAP_GAS,
        _ANNOTATION,
        'Annotated[NetworkRef, OfFramework("pypsa"), OfFramework("pypsa")]',
        "Annotated[NetworkRef, OfFramework",
    ),
    "a network type with its framework first": _Edit(
        _CHEAP_GAS, _ANNOTATION, 'Annotated[OfFramework("pypsa"), NetworkRef]', "Annotated[Of"
    ),
    "a framework with a keyword": _Edit(
        _CHEAP_GAS,
        _ANNOTATION,
        'Annotated[NetworkRef, OfFramework("pypsa", name="pypsa")]',
        "Annotated[",
    ),
    "a network type of another class": _Edit(
        _CHEAP_GAS,
        _ANNOTATION,
        'Annotated[str, OfFramework("pypsa")]',
        "Annotated[",
        more=((_NETWORK_REF_IMPORT, ""),),
    ),
    "a framework of two strings": _Edit(
        _CHEAP_GAS, _ANNOTATION, 'Annotated[NetworkRef, OfFramework("py", "psa")]', "Annotated["
    ),
    "a framework that is not a string": _Edit(
        _CHEAP_GAS, _ANNOTATION, "Annotated[NetworkRef, OfFramework(1)]", "Annotated["
    ),
    "a framework read from a variable": _Edit(
        _CHEAP_GAS, _ANNOTATION, "Annotated[NetworkRef, OfFramework(base)]", "Annotated["
    ),
    "a pass function above the workflow function": _Edit(
        _RAISE_GAS,
        f"{_ENTRY_FUNCTION}{_PASS_FUNCTION}",
        f"{_PASS_FUNCTION}\n\n{_ENTRY_FUNCTION.rstrip()}\n",
        "def raise_loop_pass",
    ),
    "a comparison of two plain values": _Edit(_PRICE_CHECK, _TEST, "    if 3 > 2.0:\n", "3 > 2.0"),
    "a pass function with no stop test": _Edit(
        _RAISE_GAS,
        _SOLVE_AND_STOP,
        '    solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")\n',
        "loop_until(",
    ),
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
        _CHEAP_GAS,
        _STEPS_IMPORT,
        "from tz_ps_workflow.steps import load as fetch, solve\n",
        "load as",
    ),
    "a star import": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import *\n", "*\n"
    ),
    "a name that the workflow modules do not give": _Edit(
        _CHEAP_GAS,
        _NETWORK_REF_IMPORT,
        "from tz_ps_models import NetworkRef, VersionId\n",
        "VersionId",
    ),
    "a function of a step module that is not a step": _Edit(
        _CHEAP_GAS,
        _STEPS_IMPORT,
        "from tz_ps_workflow.steps import get_current_step, load, solve\n",
        "get_current_step,",
        more=((_SOLVE, f'    get_current_step(id="current")\n{_SOLVE}'),),
    ),
    "a module that a step module holds": _Edit(
        _CHEAP_GAS, _STEPS_IMPORT, "from tz_ps_workflow.steps import load, math, solve\n", "math"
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
        _CHEAP_GAS,
        _DEF,
        'def cheap_gas(*, base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:\n',
        "def cheap_gas(*",
    ),
    "a variable with no annotation": _Edit(
        _CHEAP_GAS,
        _DEF,
        'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")], cost) -> None:\n',
        "cost) ->",
    ),
    "a variable of a type that is not a name": _Edit(
        _CHEAP_GAS,
        _DEF,
        'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")] | None) -> None:\n',
        'Annotated[NetworkRef, OfFramework("pypsa")] | None',
    ),
    "a variable of a type that the module does not import": _Edit(
        _CHEAP_GAS,
        _DEF,
        'def cheap_gas(base: Annotated[NetworkRef, OfFramework("pypsa")], fuel: Fuel) -> None:\n',
        "Fuel)",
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
    "a starred item": _Edit(_CHEAP_GAS, 'carrier="gas"', "carrier=[*()]", "*()"),
    "an attribute of a variable": _Edit(
        _CHEAP_GAS, _LOAD, '    load_output = load(base.project, id="load")\n', "base.project"
    ),
    "a private field of an output": _Edit(
        _CHEAP_GAS, _SOLVE, '    solve(cheap_gas_output._model, id="solve")\n', "cheap_gas_output._"
    ),
    "a private field after more fields than the recursion limit": _Edit(
        _CHEAP_GAS,
        _SOLVE,
        f'    solve(cheap_gas_output{".x" * _PAST_THE_RECURSION_LIMIT}._model, id="solve")\n',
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
    "a chained comparison": _Edit(
        _PRICE_CHECK, _TEST, "    if 10.0 < gas_price > 50.0:\n", "10.0 < gas_price"
    ),
    "an identity test": _Edit(_PRICE_CHECK, _TEST, "    if gas_price is None:\n", "gas_price is"),
    "a constant condition": _Edit(_PRICE_CHECK, _TEST, "    if True:\n", "True:"),
    "more negations than the builder can copy": _Edit(
        _PRICE_CHECK, _TEST, f"    if {'not ' * 500}gas_price > 50.0:\n", "if not"
    ),
    "more negations than the recursion limit": _Edit(
        _PRICE_CHECK,
        _TEST,
        f"    if {'not ' * _PAST_THE_RECURSION_LIMIT}gas_price > 50.0:\n",
        "if not",
    ),
    "an elif": _Edit(
        _PRICE_CHECK,
        _OTHERWISE,
        f"    elif gas_price < 0.0:\n        if_expensive_output = load_output\n{_OTHERWISE}",
        "elif",
    ),
    "an if with no else": _Edit(_PRICE_CHECK, _OTHERWISE, "", "if gas_price"),
    "a branch that gives another output": _Edit(
        _PRICE_CHECK, _OTHERWISE, "    else:\n        other_output = load_output\n", "other_output"
    ),
    "a branch that gives a name after a step": _Edit(
        _PRICE_CHECK,
        _OTHERWISE,
        "    else:\n"
        '        set_fuel_cost(load_output, carrier="coal", cost_per_mwh=1.0, id="cap")\n'
        "        if_expensive_output = load_output\n",
        "load_output\n    solve",
    ),
    "a loop body that the module does not define": _Edit(
        _RAISE_GAS, "        raise_loop_pass,\n", "        other_pass,\n", "other_pass"
    ),
    "a loop body that is not a name": _Edit(
        _RAISE_GAS,
        "        raise_loop_pass,\n",
        "        raise_loop_pass(),\n",
        "raise_loop_pass(),",
    ),
    "a loop body that another loop names": _Edit(
        _RAISE_GAS,
        _SAVE,
        "    raise_loop_output = loop_until(\n"
        '        raise_loop_pass, start=raise_loop_output, max_passes=1, id="raise-loop"\n'
        f"    )\n{_SAVE}",
        "raise_loop_pass, start=raise_loop_output",
    ),
    "a loop with no pass limit": _Edit(
        _RAISE_GAS,
        "        max_passes=max_passes,\n",
        "",
        "loop_until(",
        says="loop_until takes max_passes=",
    ),
    "a pass whose input has another name": _Edit(
        _RAISE_GAS, _PASS_DEF, "def raise_loop_pass(net: Network, step_mw: float)", "net:"
    ),
    "a pass that reads a variable it does not take": _Edit(
        _RAISE_GAS, _PASS_DEF, "def raise_loop_pass(loop_input: Network)", "step_mw),"
    ),
    "a pass that does not end with NextPass": _Edit(
        _RAISE_GAS,
        "    return NextPass(raise_output)\n",
        "    return raise_output\n",
        "return raise",
    ),
    "a stop test that gives no Finished": _Edit(
        _RAISE_GAS,
        "        return Finished(solve_output.network)\n",
        "        return solve_output.network\n",
        "return solve_output.network",
    ),
    "a member that its Enum does not have, in a pass": _Edit(
        _RAISE_GAS, "OnInfeasible.CONTINUE", "OnInfeasible.LATER", "OnInfeasible.LATER"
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
        _CHEAP_GAS,
        _STEPS_IMPORT,
        "from tz_ps_workflow.steps import load, save, solve\n",
        "save, solve\n",
    ),
    "a loop start other than the step before the loop": _Edit(
        _RAISE_GAS,
        "        start=check_gas_output,\n",
        "        start=load_output,\n",
        "load_output,\n        max",
        more=(
            (
                _SAVE,
                "    check_predicate(check_gas_output, "
                'has_component=ComponentId(component_type="Generator", name="gas"), id="again")\n'
                f"{_SAVE}",
            ),
        ),
    ),
    "an empty branch that gives another value": _Edit(
        _PRICE_CHECK,
        "        if_expensive_output = load_output\n    solve",
        "        if_expensive_output = base\n    solve",
        "base\n    solve",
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
        more=((_STEPS_IMPORT, "from tz_ps_workflow.steps import Add, load, solve\n"),),
    ),
    "a type parameter": _Edit(_CHEAP_GAS, "def cheap_gas(", "def cheap_gas[T](", "T]("),
    "a class that the generator imports from another module": _Edit(
        _CHEAP_GAS,
        _NETWORK_REF_IMPORT,
        "from tz_ps_workflow.steps import NetworkRef\n",
        "NetworkRef\n",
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
    # A tuple is a value of the grammar, because over= of a branches step holds one, so the
    # value check refuses it at the call that holds it rather than at the tuple.
    "the tuple of milestone 1": _Edit(
        _RAISE_GAS,
        _GAS_COMPONENT_ID,
        'has_component=("Generator", "gas")',
        "check_predicate(",
        more=(("    ComponentId,\n", ""),),
        says="A group of values is a model, not a tuple",
    ),
    "a change of two values, in a pass": _Edit(
        _RAISE_GAS, "p_nom=Add(step_mw)", "p_nom=Add(step_mw, 1.0)", "Add(step_mw, 1.0)"
    ),
    "a condition whose output is not the name of an output": _Edit(
        _PRICE_CHECK,
        "        if_expensive_output = set_fuel_cost(\n",
        "        expensive = set_fuel_cost(\n",
        "expensive = set",
    ),
    "a branch that gives a field": _Edit(
        _PRICE_CHECK,
        _OTHERWISE,
        "    else:\n        if_expensive_output.x = load_output\n",
        "if_expensive_output.x",
    ),
    "a name that the module uses and does not import": _Edit(
        _RAISE_GAS, "from tz_ps_conductor import Network\n", "", _FIRST_IMPORT
    ),
    "a loop that does not pass a variable that its pass reads": _Edit(
        _RAISE_GAS, "        step_mw=step_mw,\n", "", "loop_until("
    ),
    "an addition in a test": _Edit(
        _CUT_GAS,
        "abs(wind_mw_output - previous_wind_mw)",
        "abs(wind_mw_output + previous_wind_mw)",
        "wind_mw_output + previous_wind_mw",
    ),
    "a floor division in a test": _Edit(
        _CUT_GAS, "/ previous_wind_mw < tolerance", "// previous_wind_mw < tolerance", "abs("
    ),
    "abs of two values": _Edit(
        _CUT_GAS,
        "abs(wind_mw_output - previous_wind_mw)",
        "abs(wind_mw_output, previous_wind_mw)",
        "abs(",
    ),
    "arithmetic on plain values alone": _Edit(
        _CUT_GAS, "/ previous_wind_mw < tolerance", "/ (1.0 - 2.0) < tolerance", "1.0 - 2.0"
    ),
    "a read of the pass before of a number": _Edit(
        _CUT_GAS,
        'current_pass.previous("wind-mw")',
        "current_pass.previous(1)",
        "current_pass.previous(1)",
    ),
    "a statement outside the grammar before a malformed read of the pass before": _Edit(
        _CUT_GAS,
        '    solve_output = solve(loop_input, id="solve")\n',
        '    while True:\n        pass\n    solve_output = solve(loop_input, id="solve")\n',
        "while True:",
        more=(('current_pass.previous("wind-mw")', "current_pass.previous(1)"),),
    ),
    "a read of the pass before of no step": _Edit(
        _CUT_GAS,
        'current_pass.previous("wind-mw")',
        "current_pass.previous()",
        "current_pass.previous()",
    ),
    "a read of the pass before with a keyword": _Edit(
        _CUT_GAS,
        'current_pass.previous("wind-mw")',
        'current_pass.previous("wind-mw", field="p_nom")',
        'current_pass.previous("wind-mw", field',
    ),
    "a field of the pass other than its number": _Edit(
        _THREE_VALUED,
        "current_pass.number >= passes",
        "current_pass.loop_key >= passes",
        "current_pass.loop_key",
        says="a test reads current_pass.number alone of the pass",
    ),
    "Not of two conditions": _Edit(
        _THREE_VALUED, "> tolerance),", "> tolerance, passes > 1),", "Not((wind"
    ),
    "a join of one condition": _Edit(
        _THREE_VALUED, "        lambda: current_pass.number >= passes,\n", "", "Any("
    ),
    "a join with a keyword": _Edit(
        _THREE_VALUED,
        "        lambda: current_pass.number >= passes,\n",
        "        lambda: current_pass.number >= passes,\n        also=lambda: passes > 1,\n",
        "Any(",
    ),
    "a condition of a join that is not a lambda": _Edit(
        _THREE_VALUED,
        "lambda: previous_solve_is_feasible",
        "previous_solve_is_feasible",
        "previous_solve_is_feasible != ",
    ),
    "a lambda with a parameter": _Edit(
        _THREE_VALUED,
        "lambda: current_pass.number",
        "lambda passed: current_pass.number",
        "lambda passed",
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
    assert edit.says in str(refusal.value)


@pytest.mark.parametrize("limit", _RECURSION_LIMITS)
@pytest.mark.parametrize("negations", [98, 500, _PAST_THE_RECURSION_LIMIT])
def test_a_condition_nested_past_the_fixed_depth_is_refused_at_any_recursion_limit(
    tmp_path: Path,
    set_recursion_limit: Callable[[int], None],
    limit: int,
    negations: int,
) -> None:
    # Arrange
    test = f"    if {'not ' * negations}gas_price > 50.0:\n"
    text = _apply_edits(_PRICE_CHECK, ((_TEST, test),))
    (tmp_path / "module.py").write_text(text, encoding="utf-8")
    set_recursion_limit(limit)

    # Act
    with pytest.raises(NotGeneratedCodeError, match="nests deeper") as refusal:
        Workflow.load_module(tmp_path / "module.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == _find_position(text, "if not")


@pytest.mark.parametrize("limit", _RECURSION_LIMITS)
def test_a_condition_just_under_the_fixed_depth_loads_at_any_recursion_limit(
    tmp_path: Path, set_recursion_limit: Callable[[int], None], limit: int
) -> None:
    # Arrange
    test = f"    if {'not ' * 97}gas_price > 50.0:\n"
    (tmp_path / "module.py").write_text(
        _apply_edits(_PRICE_CHECK, ((_TEST, test),)), encoding="utf-8"
    )
    set_recursion_limit(limit)

    # Act
    Workflow.load_module(tmp_path / "module.py").write(tmp_path / "written.py")

    # Assert
    assert (tmp_path / "written.py").read_text(encoding="utf-8").count("not ") == 97


def test_a_refusal_counts_the_column_in_characters(tmp_path: Path) -> None:
    text = _CHEAP_GAS.replace('carrier="gas"', 'carrier="gaz ☃", x=f"z"')
    (tmp_path / "cheap_gas.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "cheap_gas.py")

    assert (refusal.value.line, refusal.value.column) == _find_position(text, 'f"z"')


_CAUSED: dict[str, tuple[_Edit, type[Exception]]] = {
    "a network variable of a plain NetworkRef": (
        _Edit(
            _CHEAP_GAS,
            _ANNOTATION,
            "NetworkRef",
            "base: NetworkRef",
            more=(
                ("from typing import Annotated\n\n", ""),
                ("from tz_ps_workflow import OfFramework\n", ""),
            ),
        ),
        UnsupportedVariableTypeError,
    ),
    "a network variable with a blank framework": (
        _Edit(_CHEAP_GAS, 'OfFramework("pypsa")', 'OfFramework(" ")', "base: Annotated"),
        MalformedNameError,
    ),
    "a network variable of a framework that nothing registers": (
        _Edit(_CHEAP_GAS, 'OfFramework("pypsa")', 'OfFramework("pyspa")', "base: Annotated"),
        UnknownFrameworkError,
    ),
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
    "a pass function with no stop test": (
        _OTHER_PYTHON["a pass function with no stop test"],
        MissingStopConditionError,
    ),
    "a NetworkRef that pydantic refuses": (
        _OTHER_PYTHON["a NetworkRef that pydantic refuses"],
        ValidationError,
    ),
    "a model that pydantic refuses": (
        _Edit(
            _RAISE_GAS,
            _GAS_COMPONENT_ID,
            'has_component=ComponentId(component_type="Generator")',
            'ComponentId(component_type="Generator")',
        ),
        ValidationError,
    ),
    "a keyword after a loop, before a part outside the grammar": (
        _Edit(
            _RAISE_GAS,
            _SAVE,
            '    save(raise_loop_output, as_new_version_of=base, id="save", colour=1)\n'
            "    print(base)\n",
            "save(raise_loop_output",
        ),
        UnknownArgumentError,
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
    "a statement after a loop call before a pass function": _Edit(
        _RAISE_GAS,
        "p_nom=Add(step_mw)",
        "p_nom=Add(step_mw) + 1",
        'f"x"',
        more=(('as_new_version_of=base, id="save"', 'as_new_version_of=f"x", id="save"'),),
    ),
    "a return type of a pass before a difference in its body": _Edit(
        _RAISE_GAS,
        "NextPass[Network]:",
        "NextPass[str]:",
        "str]:",
        more=(
            (
                'solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")',
                'solve(loop_input, id="solve", on_infeasible=OnInfeasible.CONTINUE)',
            ),
        ),
    ),
    "a return shape of a pass before its body": _Edit(
        _RAISE_GAS,
        "-> Finished[Network] | NextPass[Network]:",
        "-> object:",
        "object:",
        more=(("p_nom=Add(step_mw)", "p_nom=Add(step_mw) + 1"),),
    ),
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
        "from tz_ps_workflow.steps import load, save, solve\n",
        "save, solve\n",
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


def test_a_named_argument_given_by_position_is_refused_at_that_argument(tmp_path: Path) -> None:
    """The generated call holds fewer positional arguments than this one, and the place of the
    whole call sorts before every argument in it."""
    text = _CHEAP_GAS.replace('carrier="gas", cost_per_mwh=35.0', '"gas", 35.0')
    (tmp_path / "module.py").write_text(text, encoding="utf-8")

    with pytest.raises(NotGeneratedCodeError) as refusal:
        Workflow.load_module(tmp_path / "module.py")

    assert (refusal.value.line, refusal.value.column) == _find_position(text, '"gas"')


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
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="{package}.{function}", version=1)
def {function}(net: Network, cost_per_mwh: float) -> Network:
    return net
"""

_COSTS = """\
# costs.py, generated by tz_ps_workflow
from typing import Annotated

from announced_costs.steps import set_cost
from tz_ps_models import NetworkRef
from tz_ps_workflow import OfFramework
from tz_ps_workflow.steps import load


def costs(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:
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
    load_import = "from tz_ps_workflow.steps import load\n"
    text = _COSTS.replace(
        load_import, f"{load_import}from unannounced_costs.steps import set_other_cost\n"
    )
    (tmp_path / "costs.py").write_text(text, encoding="utf-8")

    # Act
    with pytest.raises(NotGeneratedCodeError, match="unannounced_costs.steps") as refusal:
        Workflow.load_module(tmp_path / "costs.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == (8, 1)
    assert "tz_ps_workflow.steps entry point" in str(refusal.value)
    assert "announced_costs" not in sys.modules
    assert "unannounced_costs" not in sys.modules


_CHAIN_STEPS = """\
from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from tz_ps_conductor import Network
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
from typing import Annotated

from chained_steps.steps import build_chain, set_cost
from tz_ps_models import NetworkRef
from tz_ps_workflow import OfFramework
from tz_ps_workflow.steps import load


def chained(base: Annotated[NetworkRef, OfFramework("pypsa")]) -> None:
    load_output = load(base, id="load")
    chain_output = build_chain(load_output, id="chain")
    set_cost(load_output, cost_per_mwh=chain_output{links}.cost_per_mwh, id="cost")
"""


@pytest.mark.parametrize("limit", _RECURSION_LIMITS)
def test_a_field_path_deeper_than_the_comparison_can_walk_is_refused_at_the_module_start(
    tmp_path: Path,
    install_step_package: _InstallStepPackage,
    set_recursion_limit: Callable[[int], None],
    limit: int,
) -> None:
    # Arrange
    install_step_package(
        "chained-steps", {"chained_steps.steps": _CHAIN_STEPS}, {"chained": "chained_steps.steps"}
    )
    text = _CHAINED.format(links=".link" * 2_000)
    (tmp_path / "chained.py").write_text(text, encoding="utf-8")
    set_recursion_limit(limit)

    # Act
    with pytest.raises(NotGeneratedCodeError, match="nests deeper") as refusal:
        Workflow.load_module(tmp_path / "chained.py")

    # Assert
    assert (refusal.value.line, refusal.value.column) == (1, 1)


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
