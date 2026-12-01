from __future__ import annotations

import importlib
import sys
from typing import Any

import yaml
from tz_ps_testing.paths import BACKEND, REPOSITORY

_SETTINGS = BACKEND / "mutation.toml"
_WORKFLOW = REPOSITORY / ".github" / "workflows" / "mutation-tests.yml"
# What the mutate job spends outside the two budgets: the install, the artifacts, mutmut's
# grace period on a stop, and the write of every mutant's record after the kill matrix.
_MUTATE_RESERVE_MINUTES = 40


def _load_settings() -> Any:
    sys.path.insert(0, str(BACKEND))
    try:
        return importlib.import_module("ci_scripts.mutation_kit.settings").load_settings(_SETTINGS)
    finally:
        sys.path.remove(str(BACKEND))


def test_the_budgets_of_the_mutate_job_fit_its_time_limit() -> None:
    limits = _load_settings().limits
    job = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))["jobs"]["mutate"]

    budgeted = limits.mutmut_minutes + limits.matrix_minutes + _MUTATE_RESERVE_MINUTES

    assert budgeted <= job["timeout-minutes"]
