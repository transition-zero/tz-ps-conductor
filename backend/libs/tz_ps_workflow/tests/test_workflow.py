from __future__ import annotations

import pytest
from tz_ps_testing.workflow_steps import calculate_component_count, load
from tz_ps_workflow import DuplicateStepError, Output, Var, Workflow


def test_each_builder_call_changes_the_workflow_in_place_and_returns_it() -> None:
    workflow = Workflow("cheap-gas")

    assert workflow.add_network_variable("base", framework="pypsa") is workflow
    assert workflow.add_step("load", load, Var("base")) is workflow
    with pytest.raises(DuplicateStepError):
        workflow.add_step("load", load, Var("base"))


def test_a_copy_changes_apart_from_the_workflow_it_copies() -> None:
    original = (
        Workflow("cheap-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )

    copied = original.copy().add_step(
        "count", calculate_component_count, Output("load"), "Generator"
    )
    original.add_step("count", calculate_component_count, Output("load"), "Generator")

    with pytest.raises(DuplicateStepError):
        copied.add_step("count", calculate_component_count, Output("load"), "Generator")
