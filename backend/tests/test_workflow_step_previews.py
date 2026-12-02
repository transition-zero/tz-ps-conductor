from __future__ import annotations

from typing import Final

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkRef, PreviewTable, StepPreview, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_testing.workflow_steps import (
    add_unmapped_name,
    build_estimate,
    build_limit_group,
    list_component_names,
    list_limits,
    remove_absent_component,
)
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.errors import StepPreviewNotFoundError
from tz_ps_workflow.steps import load

from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_GENERATOR_COUNT: Final = 25

_TIMESTEP_COUNT: Final = 48

_PREVIEW_ROWS: Final = 10


def _save_wide_network() -> NetworkRef:
    """One bus, one load and 25 generators over 48 timesteps, so every preview of it has
    more rows than a preview keeps. Each ``p_max_pu`` value differs by generator and by
    timestep, so a preview that repeats one timestep or one component shows it. Only the last
    generator holds a ``p_min_pu`` series, so a preview that reads the first ten components
    alone misses that attribute."""
    Project.create(RUN_PROJECT)
    network = Network(name="wide", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = RUN_PROJECT
    network.timesteps = tuple(f"t{hour:02d}" for hour in range(_TIMESTEP_COUNT))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[100.0] * _TIMESTEP_COUNT)
    for number in range(_GENERATOR_COUNT):
        late = {"p_min_pu": [0.5] * _TIMESTEP_COUNT} if number == _GENERATOR_COUNT - 1 else {}
        network.add_component(
            "Generator",
            f"gas-{number:02d}",
            bus="bus",
            p_nom=float(number),
            p_max_pu=[number / 100.0 + hour / 1000.0 for hour in range(_TIMESTEP_COUNT)],
            **late,
        )
    network.save(title="v1")
    return NetworkRef(project=RUN_PROJECT, name="wide")


def _run_preview_workflow(base: NetworkRef) -> WorkflowRun:
    workflow = (
        Workflow("previews")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("names", list_component_names, Output("load"), "Generator")
        .add_step("limits", list_limits, Output("load"))
        .add_step("estimate", build_estimate, Output("load"))
        .add_step("hourly", build_limit_group, Output("load"), "HOURLY")
        .add_step("unbounded", build_limit_group, Output("load"), "UNBOUNDED")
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
    assert [row[0] for row in series.rows] == [f"t{hour:02d}" for hour in range(_PREVIEW_ROWS)]
    assert series.rows[0] == ("t00", *(number / 100.0 for number in range(_GENERATOR_COUNT)))
    first_generator = series.columns.index("gas-00")
    assert [row[first_generator] for row in series.rows] == [
        hour / 1000.0 for hour in range(_PREVIEW_ROWS)
    ]


def test_a_series_table_holds_a_column_for_every_component_of_its_type() -> None:
    """Decision 2 of ``docs/specs/2026-11-03-workflow-step-previews-design.md`` cuts the rows
    of a series table and keeps every column."""
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("load")

    series = _find_table(preview, "Generator.p_max_pu")
    assert series.columns[1:] == tuple(f"gas-{number:02d}" for number in range(_GENERATOR_COUNT))


def test_a_series_of_a_component_after_the_first_ten_still_has_its_table() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("load")

    series = _find_table(preview, "Generator.p_min_pu")
    assert series.rows[0][-1] == 0.5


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


def test_a_preview_cuts_the_sequence_that_an_enum_member_holds() -> None:
    """An Enum member is a plain value whose own value carries the rows, so the preview must
    reach inside the member."""
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("hourly")

    assert preview.value == [float(hour) for hour in range(_PREVIEW_ROWS)]
    assert preview.is_cut is True


def test_a_preview_spells_the_number_that_an_enum_member_holds() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("unbounded")

    assert preview.value == "Infinity"


def test_a_model_previews_its_plain_fields_and_the_tables_of_its_network() -> None:
    run = _run_preview_workflow(_save_wide_network())

    preview = run.get_step_preview("estimate")

    assert preview.value == {"is_feasible": True, "objective": 0.0}
    assert _find_table(preview, "Generator").row_count == _GENERATOR_COUNT


def test_a_step_that_did_not_run_has_no_preview() -> None:
    run = _run_preview_workflow(_save_wide_network())

    with pytest.raises(StepPreviewNotFoundError, match="absent"):
        run.get_step_preview("never-ran")


def test_a_step_that_failed_has_no_preview() -> None:
    # Arrange
    base = _save_wide_network()
    workflow = (
        Workflow("previews")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("remove", remove_absent_component, Output("load"), "Generator")
    )
    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=base))

    # Act and assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    with pytest.raises(StepPreviewNotFoundError, match="absent"):
        run.get_step_preview("remove")


def test_a_component_row_is_named_for_the_component_not_for_an_unmapped_column() -> None:
    # Arrange
    base = _save_wide_network()
    workflow = (
        Workflow("previews")
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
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
