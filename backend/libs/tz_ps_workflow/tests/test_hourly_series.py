from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from pydantic import ValidationError
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import HourlySeries, TimestepsMismatchError, Var, Workflow, WorkflowRun

_TIMESTEPS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00")

_SHARE_STEPS = """\
from tz_ps_workflow import HourlySeries, step

TIMESTEPS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00")


@step(name="share.build", version=1)
def build_share(start: float) -> HourlySeries:
    return HourlySeries(timesteps=TIMESTEPS, values=(start, start / 2.0, 0.0))
"""


@pytest.fixture
def share(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "share-steps", {"share_steps.steps": _SHARE_STEPS}, {"share": "share_steps.steps"}
    )
    return importlib.import_module("share_steps.steps")


def _run_build_share(share: types.ModuleType) -> WorkflowRun:
    workflow = (
        Workflow("share")
        .add_variable("start", float)
        .add_step("build", share.build_share, Var("start"))
    )
    return get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))


def test_a_recorded_hourly_series_reads_back_with_its_time_labels(
    share: types.ModuleType,
) -> None:
    run = _run_build_share(share)

    output = run.get_step_output("build")

    assert output == HourlySeries(timesteps=_TIMESTEPS, values=(1.0, 0.5, 0.0))


def test_a_series_whose_time_labels_match_passes_the_guard() -> None:
    series = HourlySeries(timesteps=_TIMESTEPS, values=(1.0, 0.5, 0.0))

    series.validate_timesteps(_TIMESTEPS)


def test_a_series_with_other_time_labels_is_refused() -> None:
    series = HourlySeries(timesteps=_TIMESTEPS, values=(1.0, 0.5, 0.0))

    with pytest.raises(TimestepsMismatchError) as refusal:
        series.validate_timesteps(("2031-01-01T00:00:00", *_TIMESTEPS[1:]))

    assert "2030-01-01T00:00:00" in str(refusal.value)
    assert "2031-01-01T00:00:00" in str(refusal.value)


def test_a_series_shorter_than_the_time_labels_it_is_read_against_is_refused() -> None:
    series = HourlySeries(timesteps=_TIMESTEPS[:2], values=(1.0, 0.5))

    with pytest.raises(TimestepsMismatchError) as refusal:
        series.validate_timesteps(_TIMESTEPS)

    assert "2 time labels" in str(refusal.value)
    assert "3" in str(refusal.value)


def test_a_series_whose_time_labels_are_in_another_order_is_refused() -> None:
    """A series is positional inside itself, and nothing in the composer sorts timesteps,
    so a reorder is a fault and not something to repair."""
    series = HourlySeries(timesteps=_TIMESTEPS, values=(1.0, 0.5, 0.0))

    with pytest.raises(TimestepsMismatchError):
        series.validate_timesteps(tuple(reversed(_TIMESTEPS)))


def test_a_series_with_fewer_values_than_time_labels_is_refused_when_it_is_read() -> None:
    """``model_construct`` builds a recorded series without a validator, so the guard is
    the one check that every reader runs."""
    series = HourlySeries.model_construct(timesteps=_TIMESTEPS, values=(1.0, 0.5))

    with pytest.raises(TimestepsMismatchError) as refusal:
        series.validate_timesteps(_TIMESTEPS)

    assert "3 time labels and 2 values" in str(refusal.value)


def test_a_time_label_that_holds_the_nul_character_is_refused() -> None:
    """No stored text holds NUL, and a recorded series puts its labels in the object
    store."""
    with pytest.raises(ValidationError):
        HourlySeries(timesteps=("2030-01-01T00:00:00\x00",), values=(1.0,))


def test_a_series_is_frozen() -> None:
    series = HourlySeries(timesteps=_TIMESTEPS, values=(1.0, 0.5, 0.0))

    with pytest.raises(ValidationError):
        series.values = (0.0, 0.0, 0.0)
