from __future__ import annotations

import os
import sys

import pytest
from tz_ps_ports import SolverDependencies
from tz_ps_solver_pypsa import solver
from tz_ps_solver_support import openblas_core
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


@pytest.mark.skipif(sys.platform != "win32", reason="only the Windows wheel needs it")
def test_the_solver_chooses_the_core_before_it_loads_highs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    calls: list[str] = []

    def configure(environ: object, has_processor_feature: object) -> None:
        assert environ is os.environ
        if sys.platform == "win32":
            assert has_processor_feature is openblas_core.has_processor_feature
        calls.append("choose the core")

    def read_highs_algorithms() -> tuple[str, ...]:
        calls.append("load HiGHS")
        return ()

    monkeypatch.setattr(openblas_core, "configure_openblas_core", configure)
    monkeypatch.setattr(solver, "_read_accepted_highs_algorithms", read_highs_algorithms)

    # Act
    solver.PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Assert
    assert calls == ["choose the core", "load HiGHS"]
