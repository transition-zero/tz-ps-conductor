from __future__ import annotations

import importlib
import sys
from typing import Any

import yaml
from tz_ps_testing.paths import BACKEND, REPOSITORY

_SETTINGS = BACKEND / "mutation.toml"
_WORKFLOW = REPOSITORY / ".github" / "workflows" / "mutation-tests.yml"
_CHECK_STEP = "Name each test that fails under mutmut"
_MUTATE_STEP_ID = "mutate"
# What the mutate job spends outside the two budgets: the install, the artifacts, mutmut's
# grace period on a stop, and the write of every mutant's record after the kill matrix.
_MUTATE_RESERVE_MINUTES = 40


def _load_settings() -> Any:
    sys.path.insert(0, str(BACKEND))
    try:
        return importlib.import_module("ci_scripts.mutation_kit.settings").load_settings(_SETTINGS)
    finally:
        sys.path.remove(str(BACKEND))


def _load_mutate_job() -> dict[str, Any]:
    workflow = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))
    job: dict[str, Any] = workflow["jobs"]["mutate"]
    return job


def _find_step(job: dict[str, Any], name: str) -> dict[str, Any]:
    [step] = [step for step in job["steps"] if step.get("name") == name]
    found: dict[str, Any] = step
    return found


def test_the_budgets_of_the_mutate_job_fit_its_time_limit() -> None:
    limits = _load_settings().limits
    job = _load_mutate_job()

    budgeted = limits.mutmut_minutes + limits.matrix_minutes + _MUTATE_RESERVE_MINUTES

    assert budgeted <= job["timeout-minutes"]


def test_the_check_step_runs_only_when_the_mutate_step_failed() -> None:
    """An id the steps do not hold leaves the condition false for ever, and the kit's
    check then names no test."""
    job = _load_mutate_job()

    condition = _find_step(job, _CHECK_STEP)["if"]

    assert f"steps.{_MUTATE_STEP_ID}.outcome == 'failure'" in condition
    # Without a status function GitHub adds success(), which no failure can meet.
    assert "failure()" in condition
    assert [step for step in job["steps"] if step.get("id") == _MUTATE_STEP_ID]
