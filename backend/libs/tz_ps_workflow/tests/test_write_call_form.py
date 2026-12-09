from __future__ import annotations

import types
from pathlib import Path

from tz_ps_testing.workflow_steps import (
    Fuel,
    load,
    remove_components,
    set_component_values,
    set_marginal_cost,
)
from tz_ps_workflow import Output, Var, Workflow


def _write(workflow: Workflow, folder: Path, file_name: str = "sample.py") -> str:
    workflow.write(folder / file_name)
    return (folder / file_name).read_text(encoding="utf-8")


def test_a_call_in_positional_form_and_one_in_keyword_form_generate_the_same_module(
    tmp_path: Path,
) -> None:
    # Arrange
    positional = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_marginal_cost, Output("load"), "gas", 35.0)
    )
    keyword = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_marginal_cost, generator="gas", cost_per_mwh=35.0)
    )
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()

    # Act
    written = _write(positional, tmp_path / "a")

    # Assert
    assert written == _write(keyword, tmp_path / "b")


def test_each_named_argument_is_written_by_keyword_after_the_input(tmp_path: Path) -> None:
    workflow = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_marginal_cost, Output("load"), "gas", 35.0)
    )

    written = _write(workflow, tmp_path)

    assert 'set_marginal_cost(load_output, generator="gas", cost_per_mwh=35.0, id="cheap-gas")' in (
        written
    )


def test_a_named_argument_is_written_in_the_order_of_the_signature(tmp_path: Path) -> None:
    """``cost_per_mwh`` is given first and declared second, so the text must swap them back."""
    workflow = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_marginal_cost, cost_per_mwh=35.0, generator="gas")
    )

    written = _write(workflow, tmp_path)

    assert 'generator="gas", cost_per_mwh=35.0' in written


def test_the_entries_of_a_keywords_parameter_are_written_in_name_order(tmp_path: Path) -> None:
    workflow = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step(
            "set",
            set_component_values,
            component_type="Generator",
            name="gas-1",
            marginal_cost=35.0,
            carrier=Fuel.GAS,
        )
    )

    written = _write(workflow, tmp_path)

    assert written.index("carrier=") < written.index("marginal_cost=")


def test_a_star_parameter_keeps_the_arguments_before_it_positional(tmp_path: Path) -> None:
    """A keyword argument before a ``*`` member would not parse."""
    workflow = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("retire", remove_components, Output("load"), "Generator", "coal-1", "coal-2")
    )

    written = _write(workflow, tmp_path)

    assert 'remove_components(load_output, "Generator", "coal-1", "coal-2", id="retire")' in written


def test_a_positional_only_parameter_is_written_by_position(
    tmp_path: Path, keywordless_steps: types.ModuleType
) -> None:
    """``scale`` takes two positional-only parameters, so a rule that only writes the input
    by position would write ``factor`` by keyword, which the call refuses."""
    workflow = Workflow("sample").add_step("scale", keywordless_steps.scale, 1.0, 2.0, extra=3.0)

    written = _write(workflow, tmp_path)

    assert 'scale(1.0, 2.0, extra=3.0, id="scale")' in written


def test_a_module_in_the_one_form_reads_back_and_generates_the_same_text(
    tmp_path: Path,
) -> None:
    workflow = (
        Workflow("sample")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("cheap-gas", set_marginal_cost, Output("load"), "gas", 35.0)
        .add_step("retire", remove_components, Output("cheap-gas"), "Generator", "coal-1")
    )
    first = _write(workflow, tmp_path)

    read_back = Workflow.load_module(tmp_path / "sample.py")

    (tmp_path / "again").mkdir()
    assert _write(read_back, tmp_path / "again") == first
