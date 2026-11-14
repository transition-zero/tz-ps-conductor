from __future__ import annotations

from typing import Final

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkRef, PreviewTable, StepPreview
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import (
    add_unmapped_name,
    build_estimate,
    list_component_names,
    list_limits,
)
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.errors import StepPreviewNotFoundError
from tz_ps_workflow.steps import load

from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_GENERATOR_COUNT: Final = 25

_TIMESTEP_COUNT: Final = 48

_PREVIEW_ROWS: Final = 10


def _save_wide_network() -> NetworkRef:
    """One bus, one load and 25 generators over 48 timesteps, so every preview of it has
    more rows than a preview keeps."""
    Project.create(RUN_PROJECT)
    network = Network(name="wide", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = RUN_PROJECT
    network.timesteps = tuple(f"t{hour:02d}" for hour in range(_TIMESTEP_COUNT))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[100.0] * _TIMESTEP_COUNT)
    for number in range(_GENERATOR_COUNT):
        network.add_component(
            "Generator",
            f"gas-{number:02d}",
            bus="bus",
            p_nom=float(number),
            p_max_pu=[number / 100.0] * _TIMESTEP_COUNT,
        )
    network.save(title="v1")
    return NetworkRef(project=RUN_PROJECT, name="wide")


def _run_preview_workflow(base: NetworkRef) -> WorkflowRun:
    workflow = (
        Workflow("previews")
        .add_variable("base", NetworkRef)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
        .add_step("limits", list_limits, Output("load"))
        .add_step("estimate", build_estimate, Output("load"))
    )
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=base))


def _find_table(preview: StepPreview, name: str) -> PreviewTable:
    return next(table for table in preview.tables if table.name == name)


def test_a_recompute_step_has_a_preview_of_its_output() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("names")

    assert preview.step_key == "names"
    assert preview.value == [f"gas-{number:02d}" for number in range(_PREVIEW_ROWS)]


def test_a_network_previews_the_first_ten_components_of_each_type_with_their_count() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("load")

    generators = _find_table(preview, "Generator")
    assert generators.row_count == _GENERATOR_COUNT
    assert len(generators.rows) == _PREVIEW_ROWS
    assert [row[0] for row in generators.rows] == [
        f"gas-{number:02d}" for number in range(_PREVIEW_ROWS)
    ]


def test_a_network_previews_the_first_ten_timesteps_of_each_series_with_their_count() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("load")

    series = _find_table(preview, "Generator.p_max_pu")
    assert series.row_count == _TIMESTEP_COUNT
    assert len(series.rows) == _PREVIEW_ROWS
    assert series.columns[0] == "timestep"
    assert series.rows[0] == ("t00", *(number / 100.0 for number in range(_PREVIEW_ROWS)))


def test_a_preview_spells_a_number_that_is_not_finite_as_a_string() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("limits")

    assert preview.value == ["NaN", "Infinity", "-Infinity", 1.0]


def test_a_list_of_more_than_ten_items_is_cut_and_marked() -> None:
    run = _run_preview_workflow(_save_wide_network())

    cut = run.get_step_preview("names")
    whole = run.get_step_preview("limits")

    assert cut.is_cut is True
    assert whole.is_cut is False


def test_a_model_previews_its_plain_fields_and_the_tables_of_its_network() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("estimate")

    assert preview.value == {"is_feasible": True, "objective": 0.0}
    assert _find_table(preview, "Generator").row_count == _GENERATOR_COUNT


def test_a_step_that_did_not_run_has_no_preview() -> None:
    run = _run_preview_workflow(_save_wide_network())

    with pytest.raises(StepPreviewNotFoundError, match="absent"):
        run.get_step_preview("never-ran")


def test_a_component_row_is_named_for_the_component_not_for_an_unmapped_column() -> None:
    # Arrange
    base = _save_wide_network()
    workflow = (
        Workflow("previews")
        .add_variable("base", NetworkRef)
        .add_step("load", load, Var("base"))
        .add_step("relabel", add_unmapped_name, Output("load"), "Generator", "gas-00")
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=base))

    # Act
    preview = run.get_step_preview("relabel")

    # Assert
    generators = _find_table(preview, "Generator")
    named = generators.columns.index("name")
    assert generators.rows[0][named] == "gas-00", generators.rows[0]
