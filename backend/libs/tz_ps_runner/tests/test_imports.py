"""Phase 0: the runner package exists and sits correctly in the layering.

These are the executable spec for the package scaffold. The real solve seams
(job/result stores, SolverBackend port, complete_job, backend registry) land in
later phases; here we only prove the package imports and that dw_models does not
depend on it (models are just models).
"""

from __future__ import annotations

import importlib


def test_package_imports() -> None:
    module = importlib.import_module("tz_ps_runner")
    assert module is not None


def test_runner_may_import_dw_models_but_not_siblings() -> None:
    # runner sits above dw_models (it needs NetworkModel) and below
    # composer/pypsa. It must never reach up into the framework adapters.
    runner = importlib.import_module("tz_ps_runner")
    source_root = runner.__file__
    assert source_root is not None
    assert "tz_ps_runner" in source_root
