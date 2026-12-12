from __future__ import annotations

import importlib
import json
import logging
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

import pytest
from tz_ps_http import workflow_forms
from tz_ps_http.errors import UnconvertibleGraphError
from tz_ps_http.workflow_forms import (
    WorkflowStepDescription,
    build_step_catalog,
    build_step_descriptions,
    build_workflow_form,
)
from tz_ps_models import (
    NetworkRef,
    VersionId,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_testing import unreadable_default_steps
from tz_ps_testing.fixtures import InstallStepPackage
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.workflow_runs import (
    GAS_SHARE,
    RAISE_GAS_FORM,
    RUN_PROJECT,
    TEN_YEARS_FORM,
    WIND_MW,
    build_cut_gas_workflow,
    build_fixed_passes_workflow,
    build_raise_gas_workflow,
    build_raised_2032_workflow,
    build_ten_years_workflow,
    write_run_code,
)
from tz_ps_testing.workflow_steps import (
    Fuel,
    Retirement,
    calculate_component_count,
    list_amounts,
    remove_components,
    set_carrier,
    set_component_values,
    set_description,
    set_marginal_cost,
)
from tz_ps_testing.workflow_steps import load as load_for_testing
from tz_ps_workflow import (
    All,
    Any,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    LoopItem,
    Not,
    OnLimit,
    Output,
    StepValueKind,
    Var,
    Workflow,
    list_steps,
)
from tz_ps_workflow.graph import StepCall, Variable, WorkflowGraph, read_run_graph
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    Set,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

pytestmark = pytest.mark.usefixtures("registered_frameworks")

_GAS: Final = ComponentId(component_type="Generator", name="gas")


def _build_raise_gas_by_keyword() -> Workflow:
    body = (
        LoopBody()
        .add_step("solve", solve, net=LoopInput(), on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "raise",
            update_component,
            net=LoopInput(),
            component_type="Generator",
            name="gas",
            p_nom=Add(Var("step_mw")),
        )
    )
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, version=Var("base"))
        .add_step("check-gas", check_predicate, net=Output("load"), has_component=_GAS)
        .add_loop_until("raise-loop", max_passes=Var("max_passes"), body=body)
        .add_step("save", save, Output("raise-loop"), as_new_version_of=Var("base"))
    )


def _read_graph(workflow: Workflow, folder: Path) -> WorkflowGraph:
    """The graph of a run of ``workflow``, read back from its stored code as the server reads
    it."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "workflow.py"
    workflow.write(path)
    object_store = InMemoryObjectStore()
    code_hash = write_run_code(object_store, path.read_text(encoding="utf-8"))
    request = WorkflowRunRequest(
        project=RUN_PROJECT, workflow_name="stored", code_hash=code_hash, values={}
    )
    record = WorkflowRunRecord(
        run_id=code_hash[:10],
        request=request,
        status=WorkflowRunStatus.QUEUED,
        created_at=datetime.now(UTC),
    )
    return read_run_graph(record, object_store)


def _build_form(workflow: Workflow, folder: Path) -> dict[str, object]:
    return build_workflow_form(_read_graph(workflow, folder)).model_dump(mode="json")


def _list_steps_by_id(form: dict[str, object]) -> dict[str, dict[str, object]]:
    steps = form["steps"]
    assert isinstance(steps, list)
    return {node["id"]: node for node in steps}


def test_two_runs_of_one_workflow_built_with_positional_and_with_keyword_arguments_give_equal_forms(
    tmp_path: Path,
) -> None:
    # Arrange
    by_position = _read_graph(build_raise_gas_workflow(), tmp_path / "by-position")
    by_keyword = _read_graph(_build_raise_gas_by_keyword(), tmp_path / "by-keyword")

    # Act
    forms = [
        build_workflow_form(graph).model_dump(mode="json") for graph in (by_position, by_keyword)
    ]

    # Assert
    # The stored module binds each call to the signature, so the two graphs read back equal
    # (#1438, decision 14).
    assert by_position == by_keyword
    assert forms == [RAISE_GAS_FORM, RAISE_GAS_FORM]


def _list_inputs(nodes: list[dict[str, object]]) -> list[tuple[str, object]]:
    """Each step's id and its ``input``, or ``None`` when the form leaves it out, in the order
    of the form, the steps of a loop and of a branch included."""
    found: list[tuple[str, object]] = []
    for node in nodes:
        if node["kind"] == "step":
            found.append((str(node["id"]), node.get("input")))
        for block in ("body", "then", "otherwise"):
            inner = node.get(block)
            if isinstance(inner, list):
                found.extend(_list_inputs(inner))
    return found


def test_a_step_has_input_only_when_it_reads_something_other_than_the_output_of_the_step_before_it(
    tmp_path: Path,
) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("first-in-pass", set_marginal_cost, generator="gas", cost_per_mwh=10.0)
        .add_step("count-in-pass", calculate_component_count, Output("first-in-pass"), "Generator")
        .set_finished_when(Output("count-in-pass") >= 1, value=Output("first-in-pass"))
        .add_step("after-the-test", set_marginal_cost, LoopInput(), "gas", 5.0)
    )
    workflow = (
        Workflow("inputs")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load_for_testing, Var("base"))
        .add_step("count", calculate_component_count, Output("load"), "Generator")
        .add_step("cost", set_marginal_cost, Output("load"), "gas", 50.0)
        .add_step("cheaper", set_marginal_cost, generator="gas", cost_per_mwh=40.0)
        .add_condition(
            "is-many",
            Output("count") > 1,
            then=Branch().add_step(
                "first-in-then", set_marginal_cost, generator="gas", cost_per_mwh=30.0
            ),
            otherwise=Branch().add_step(
                "first-in-otherwise", set_marginal_cost, Output("load"), "gas", 20.0
            ),
        )
        .add_loop_until("lower", max_passes=3, body=body)
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    steps = form["steps"]
    assert isinstance(steps, list)
    assert _list_inputs(steps) == [
        ("load", {"$var": "base"}),
        ("count", None),
        ("cost", {"$output": "load", "attributes": []}),
        ("cheaper", None),
        ("first-in-then", None),
        ("first-in-otherwise", {"$output": "load", "attributes": []}),
        ("first-in-pass", None),
        ("count-in-pass", None),
        ("after-the-test", {"$loop_input": {}}),
    ]


def test_a_condition_reads_as_dollar_objects_of_its_comparisons_and_joins(
    tmp_path: Path,
) -> None:
    # Arrange
    workflow = (
        Workflow("conditions")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_forced", bool, default=False)
        .add_step("load", load_for_testing, Var("base"))
        .add_step("count", calculate_component_count, component_type="Generator")
        .add_condition(
            "is-large",
            All(
                Output("count") > 1,
                Not(Equal(Output("count"), 3)),
                Any(Var("is_forced"), Output("count") <= 0),
            ),
            then=Branch(),
            otherwise=Branch(),
        )
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    count = {"$output": "count", "attributes": []}
    assert _list_steps_by_id(form)["is-large"] == {
        "kind": "condition",
        "id": "is-large",
        "condition": {
            "$all": [
                {"$compare": {"left": count, "operator": ">", "right": 1}},
                {"$not": {"$compare": {"left": count, "operator": "==", "right": 3}}},
                {
                    "$any": [
                        {"$var": "is_forced"},
                        {"$compare": {"left": count, "operator": "<=", "right": 0}},
                    ]
                },
            ]
        },
        "then": [],
        "otherwise": [],
    }


def test_a_model_an_enum_member_a_collection_and_a_change_read_as_plain_json_and_dollar_objects(
    tmp_path: Path,
) -> None:
    # Arrange
    pinned = NetworkRef(project=RUN_PROJECT, name="base", version_id=VersionId("9a3f11"))
    workflow = (
        Workflow("values")
        .add_network_variable("base", framework="pypsa")
        .add_variable("fuel", Fuel, default=Fuel.GAS)
        .add_step("load", load_for_testing, Var("base"))
        .add_step("retire", set_description, description=Retirement(components=[_GAS]))
        .add_step("pin", set_description, description=pinned)
        .add_step("unpinned", set_description, description=NetworkRef(project="Demo", name="b"))
        .add_step("table", set_description, description={"gas": [1.0, None], "coal": {}})
        .add_step("carrier", set_carrier, generators=["gas", "coal"], carrier=Var("fuel"))
        .add_step("unforced", set_carrier, generators=[], carrier=Fuel.COAL)
        .add_step("drop", remove_components, component_type="Generator")
        .add_step("drop-two", remove_components, Output("drop"), "Generator", "gas", "coal")
        .add_step("set", update_component, component_type="Generator", name="gas", x=Set("a"))
        .add_step("scale", update_component, component_type="Generator", name="gas", y=Scale(1.5))
        .add_step(
            "values", set_component_values, component_type="Generator", name="gas", p=2.0, c=None
        )
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    assert form["variables"] == [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {"name": "fuel", "type": "Fuel", "default": "gas"},
    ]
    keywords = {step_id: node.get("keywords") for step_id, node in _list_steps_by_id(form).items()}
    assert keywords == {
        "load": None,
        "retire": {"description": {"components": [{"component_type": "Generator", "name": "gas"}]}},
        "pin": {"description": {"project": RUN_PROJECT, "name": "base", "version_id": "9a3f11"}},
        "unpinned": {"description": {"project": "Demo", "name": "b"}},
        "table": {"description": {"gas": [1.0, None], "coal": {}}},
        "carrier": {"generators": ["gas", "coal"], "carrier": {"$var": "fuel"}},
        "unforced": {"generators": [], "carrier": "coal"},
        "drop": {"component_type": "Generator"},
        "drop-two": {"component_type": "Generator", "names": ["gas", "coal"]},
        "set": {"component_type": "Generator", "name": "gas", "x": {"$set": "a"}},
        "scale": {"component_type": "Generator", "name": "gas", "y": {"$scale": 1.5}},
        "values": {"component_type": "Generator", "name": "gas", "p": 2.0, "c": None},
    }


def test_a_network_variable_reads_with_its_framework_and_every_other_variable_without_one(
    tmp_path: Path,
) -> None:
    # Arrange
    pinned = NetworkRef(project=RUN_PROJECT, name="one-bus", version_id=VersionId("v3"))
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope", default=pinned)
        .add_variable("cut", float, default=0.5)
        .add_step("load", load, Var("base"))
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    assert form["variables"] == [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {
            "name": "other",
            "type": "NetworkRef",
            "framework": "calliope",
            "default": {"project": RUN_PROJECT, "name": "one-bus", "version_id": "v3"},
        },
        {"name": "cut", "type": "float", "default": 0.5},
    ]


def test_a_loop_gives_its_pass_limit_and_what_it_does_at_the_limit(tmp_path: Path) -> None:
    # Arrange
    body = (
        LoopBody()
        .add_step("count", calculate_component_count, component_type="Generator")
        .add_step("lower", set_marginal_cost, LoopInput(), "gas", 10.0)
        .set_finished_when(Output("count") >= 1, value=Output("lower"))
    )
    workflow = (
        Workflow("limited")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load_for_testing, Var("base"))
        .add_loop_until("lower-loop", max_passes=4, on_limit=OnLimit.CONTINUE, body=body)
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    loop = _list_steps_by_id(form)["lower-loop"]
    assert (loop["max_passes"], loop["on_limit"]) == (4, "continue")


def test_the_constraint_steps_read_as_steps_whose_bound_is_a_change(tmp_path: Path) -> None:
    # Act
    form = _build_form(build_cut_gas_workflow(), tmp_path)

    # Assert
    nodes = _list_steps_by_id(form)
    body = nodes["cut-loop"]["body"]
    assert isinstance(body, list)
    assert [nodes["add-cap"], body[-1], nodes["uncap"]] == [
        {
            "kind": "step",
            "id": "add-cap",
            "step": "workflow.add_constraint",
            "keywords": {
                "name": "gas-cap",
                "expression": 'sum(Generator[carrier="gas"].p) <= 1800',
            },
        },
        {
            "kind": "step",
            "id": "lower",
            "step": "workflow.update_constraint",
            "input": {"$loop_input": {}},
            "keywords": {"name": "gas-cap", "bound": {"$scale": {"$var": "cut"}}},
        },
        {
            "kind": "step",
            "id": "uncap",
            "step": "workflow.remove_constraint",
            "input": {"$output": "cut-loop", "attributes": []},
            "keywords": {"name": "gas-cap"},
        },
    ]


def test_the_calculate_step_reads_as_a_step_whose_expression_is_a_plain_string(
    tmp_path: Path,
) -> None:
    # Act
    form = _build_form(build_cut_gas_workflow(), tmp_path)

    # Assert
    nodes = _list_steps_by_id(form)
    body = nodes["cut-loop"]["body"]
    assert isinstance(body, list)
    assert [body[1], nodes["gas-share"]] == [
        {
            "kind": "step",
            "id": "wind-mw",
            "step": "workflow.calculate",
            "input": {"$output": "solve", "attributes": ["network"]},
            "keywords": {"expression": WIND_MW},
        },
        {
            "kind": "step",
            "id": "gas-share",
            "step": "workflow.calculate",
            "keywords": {"expression": GAS_SHARE},
        },
    ]


def test_a_loop_test_reads_as_dollar_objects_of_its_arithmetic_and_of_the_pass_before(
    tmp_path: Path,
) -> None:
    # Act
    form = _build_form(build_cut_gas_workflow(), tmp_path)

    # Assert
    body = _list_steps_by_id(form)["cut-loop"]["body"]
    assert isinstance(body, list)
    wind = {"$output": "wind-mw", "attributes": []}
    assert body[2] == {
        "kind": "finished_when",
        "condition": {
            "$compare": {
                "left": {
                    "$divide": [
                        {"$abs": {"$subtract": [wind, {"$previous": wind}]}},
                        {"$previous": wind},
                    ]
                },
                "operator": "<",
                "right": {"$var": "tolerance"},
            }
        },
        "value": {"$output": "solve", "attributes": ["network"]},
    }


def test_a_loop_test_reads_the_pass_number_as_a_dollar_object(tmp_path: Path) -> None:
    # Act
    form = _build_form(build_fixed_passes_workflow(), tmp_path)

    # Assert
    body = _list_steps_by_id(form)["fixed-loop"]["body"]
    assert isinstance(body, list)
    assert body[1]["condition"] == {
        "$compare": {"left": {"$pass_number": {}}, "operator": ">=", "right": {"$var": "passes"}}
    }


def test_the_proving_workflow_of_the_loop_over_a_list_reads_into_its_json_form(
    tmp_path: Path,
) -> None:
    # Act
    form = _build_form(build_ten_years_workflow(), tmp_path)

    # Assert
    assert form == TEN_YEARS_FORM


def test_a_condition_on_the_item_of_a_pass_reads_the_item_as_a_dollar_object(
    tmp_path: Path,
) -> None:
    # Act
    form = _build_form(build_raised_2032_workflow(), tmp_path)

    # Assert
    body = _list_steps_by_id(form)["years"]["body"]
    assert isinstance(body, list)
    assert body[1]["condition"] == {
        "$compare": {"left": {"$loop_item": {}}, "operator": "==", "right": 2032}
    }


def test_a_loop_over_a_list_gives_its_start_only_when_it_is_not_what_it_reads_by_default(
    tmp_path: Path,
) -> None:
    # Arrange
    def build_body(step_id: str) -> LoopBody:
        return LoopBody().add_step(step_id, set_marginal_cost, LoopInput(), "gas", LoopItem())

    workflow = (
        Workflow("starts")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_cheap", bool, default=True)
        .add_step("load", load_for_testing, Var("base"))
        .add_step("costs", list_amounts, Output("load"), [10.0, 20.0])
        .add_step("cheaper", set_marginal_cost, Output("load"), "gas", 5.0)
        .add_for_each("after-cheaper", items=Output("costs"), body=build_body("a"))
        .add_for_each(
            "from-load", start=Output("load"), items=Output("costs"), body=build_body("b")
        )
        .add_condition(
            "is-cheap",
            Var("is_cheap"),
            then=Branch().add_for_each("in-branch", items=Output("costs"), body=build_body("c")),
            otherwise=Branch(),
        )
    )

    # Act
    form = _build_form(workflow, tmp_path)

    # Assert
    nodes = _list_steps_by_id(form)
    then = nodes["is-cheap"]["then"]
    assert isinstance(then, list)
    loops = [nodes["after-cheaper"], nodes["from-load"], then[0]]
    assert [(loop["id"], loop.get("start")) for loop in loops] == [
        ("after-cheaper", None),
        ("from-load", {"$output": "load", "attributes": []}),
        ("in-branch", None),
    ]


@pytest.mark.parametrize(
    "key",
    [1, True, None, Fuel.COAL],
    ids=["int", "bool", "None", "Enum member"],
)
def test_a_dict_whose_key_is_not_a_str_is_refused_with_its_place(
    tmp_path: Path, key: object
) -> None:
    # Arrange
    workflow = (
        Workflow("keys")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load_for_testing, Var("base"))
        .add_step("describe", set_description, description={"gas": 1.0, key: 2.0})
    )
    graph = _read_graph(workflow, tmp_path)
    message = (
        f"step 'describe', argument 'description', holds the dict key {key!r}, and a key of "
        "the JSON form is a str"
    )

    # Act and assert
    with pytest.raises(UnconvertibleGraphError, match=f"^{re.escape(message)}$"):
        build_workflow_form(graph)


def test_the_step_descriptions_give_the_version_label_group_and_description_of_each_step(
    tmp_path: Path,
) -> None:
    # Arrange
    graph = _read_graph(build_raise_gas_workflow(), tmp_path)
    described = {step.name: step.description for step in list_steps()}

    # Act
    descriptions = build_step_descriptions(graph)

    # Assert
    assert {name: _read_names(held) for name, held in descriptions.items()} == {
        "workflow.load": (1, "Load", "Storage", described["workflow.load"]),
        "workflow.check": (1, "Check", "Model", described["workflow.check"]),
        "workflow.solve": (1, "Solve", "Model", described["workflow.solve"]),
        "workflow.change": (1, "Change", "Model", described["workflow.change"]),
        "workflow.save": (1, "Save", "Storage", described["workflow.save"]),
    }
    assert all(description.description for description in descriptions.values())


@pytest.mark.inspects_code
def test_the_step_descriptions_give_the_parameters_and_the_output_of_each_step(
    tmp_path: Path,
) -> None:
    # Arrange
    graph = _read_graph(build_raise_gas_workflow(), tmp_path)

    # Act
    solve = build_step_descriptions(graph)["workflow.solve"]

    # Assert
    assert [(held.name, held.type.kind) for held in solve.parameters] == [
        ("net", StepValueKind.NETWORK),
        ("on_infeasible", StepValueKind.ENUM),
        ("params", StepValueKind.MAPPING),
    ]
    assert (solve.package, solve.is_editable) == ("tz-ps-workflow", True)
    assert solve.output.kind is StepValueKind.MODEL


def test_the_step_descriptions_hold_each_step_that_a_path_of_a_condition_calls(
    tmp_path: Path,
) -> None:
    # Arrange
    workflow = (
        Workflow("branched")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_forced", bool, default=False)
        .add_step("load", load_for_testing, Var("base"))
        .add_condition(
            "is-forced",
            Var("is_forced"),
            then=Branch().add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=1.0),
            otherwise=Branch().add_step("drop", remove_components, component_type="Generator"),
        )
    )

    # Act
    descriptions = build_step_descriptions(_read_graph(workflow, tmp_path))

    # Assert
    assert list(descriptions) == [
        "testing.load",
        "testing.set_marginal_cost",
        "testing.remove_components",
    ]


def test_a_step_with_no_label_group_or_description_gives_none_for_each(tmp_path: Path) -> None:
    # Arrange
    workflow = (
        Workflow("plain")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load_for_testing, Var("base"))
    )

    # Act
    descriptions = build_step_descriptions(_read_graph(workflow, tmp_path))

    # Assert
    assert {name: _read_names(held) for name, held in descriptions.items()} == {
        "testing.load": (1, None, None, None)
    }


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", unreadable_default_steps.UNREADABLE_STEPS)
def test_a_step_with_an_unreadable_parameter_describes_it_as_unknown_in_a_run_graph(
    install_step_package: InstallStepPackage, name: str
) -> None:
    # Arrange
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )
    function = getattr(importlib.import_module("unreadable_steps"), name)
    call = StepCall("held", function, (Var("base"),), ())
    graph = WorkflowGraph("unreadable", (Variable("base", NetworkRef, framework="pypsa"),), (call,))

    # Act
    description = build_step_descriptions(graph)[f"unreadable.{name}"]

    # Assert
    held = json.loads(description.model_dump_json())["parameters"][1]
    assert held["type"]["kind"] == "unknown"
    assert "default" not in held


@pytest.mark.inspects_code
def test_a_step_whose_label_group_and_description_do_not_encode_describes_them_as_none(
    install_step_package: InstallStepPackage,
) -> None:
    # Arrange
    graph = _build_unreadable_graph(install_step_package, "surrogate_label")

    # Act
    descriptions = build_step_descriptions(graph)

    # Assert
    (description,) = descriptions.values()
    json.loads(description.model_dump_json())
    assert _read_names(description)[1:] == (None, None, None)


@pytest.mark.inspects_code
@pytest.mark.parametrize("name", unreadable_default_steps.UNDESCRIBABLE_STEPS)
def test_a_run_graph_that_calls_a_step_that_cannot_be_described_is_refused(
    install_step_package: InstallStepPackage, name: str
) -> None:
    # Arrange
    graph = _build_unreadable_graph(install_step_package, name)

    # Act and assert
    with pytest.raises(UnconvertibleGraphError, match="which no usable step of this server is"):
        build_workflow_form(graph)
    with pytest.raises(UnconvertibleGraphError, match="which no usable step of this server is"):
        build_step_descriptions(graph)


@pytest.mark.inspects_code
def test_a_step_that_cannot_be_described_is_logged_by_name_and_package(
    install_step_package: InstallStepPackage, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    graph = _build_unreadable_graph(install_step_package, "number_label")

    # Act
    with (
        caplog.at_level(logging.ERROR, logger="tz_ps_http"),
        pytest.raises(UnconvertibleGraphError),
    ):
        build_step_descriptions(graph)

    # Assert
    assert "'unreadable.number_label' of 'unreadable-steps'" in caplog.text


@pytest.mark.inspects_code
def test_a_step_that_cannot_be_described_is_logged_once_across_catalog_reads(
    install_step_package: InstallStepPackage, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    _build_unreadable_graph(install_step_package, "number_label")

    # Act
    with caplog.at_level(logging.ERROR, logger="tz_ps_http"):
        build_step_catalog()
        build_step_catalog()

    # Assert
    assert caplog.text.count("'unreadable.number_label' of 'unreadable-steps'") == 1


@pytest.fixture(autouse=True)
def _isolated_logged_steps(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workflow_forms, "_logged_left_out", set())


def _build_unreadable_graph(install_step_package: InstallStepPackage, name: str) -> WorkflowGraph:
    install_step_package(
        "unreadable-steps",
        {"unreadable_steps": unreadable_default_steps.SOURCE},
        {"unreadable": "unreadable_steps"},
    )
    function = getattr(importlib.import_module("unreadable_steps"), name)
    call = StepCall("held", function, (Var("base"),), ())
    return WorkflowGraph("unreadable", (Variable("base", NetworkRef, framework="pypsa"),), (call,))


def test_a_step_that_no_usable_step_of_the_server_holds_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    graph = _read_graph(build_raise_gas_workflow(), tmp_path)
    monkeypatch.setattr("tz_ps_http.workflow_forms.list_steps", list)

    # Act and assert
    with pytest.raises(
        UnconvertibleGraphError,
        match=(
            r"^the step 'load' calls tz_ps_workflow\.steps\.load, which no usable step of this "
            r"server is"
        ),
    ):
        build_workflow_form(graph)


def test_a_call_that_does_not_fit_the_signature_of_its_step_is_refused() -> None:
    # Arrange
    call = StepCall("drop", remove_components, (Var("base"),), (("names", "gas"),))
    graph = WorkflowGraph("unfit", (Variable("base", NetworkRef, framework="pypsa"),), (call,))

    # Act and assert
    with pytest.raises(UnconvertibleGraphError, match="^step 'drop': got an unexpected keyword"):
        build_workflow_form(graph)


def test_a_value_that_the_json_form_cannot_hold_is_refused_with_its_place() -> None:
    # Arrange
    call = StepCall("describe", set_description, (Var("base"),), (("description", {1, 2}),))
    graph = WorkflowGraph("unheld", (Variable("base", NetworkRef, framework="pypsa"),), (call,))
    message = "step 'describe', argument 'description', holds {1, 2}, which the JSON form cannot"

    # Act and assert
    with pytest.raises(UnconvertibleGraphError, match=f"^{re.escape(message)}"):
        build_workflow_form(graph)


def _read_names(
    description: WorkflowStepDescription,
) -> tuple[int, str | None, str | None, str | None]:
    return description.version, description.label, description.group, description.description
