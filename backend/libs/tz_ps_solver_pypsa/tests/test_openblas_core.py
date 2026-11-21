from __future__ import annotations

import os
import sys
from collections.abc import Callable

import pytest
from tz_ps_ports import SolverDependencies
from tz_ps_solver_pypsa import _openblas_core, solver
from tz_ps_solver_pypsa._openblas_core import configure_openblas_core
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

# IsProcessorFeaturePresent's PF_AVX2_INSTRUCTIONS_AVAILABLE and
# PF_AVX512F_INSTRUCTIONS_AVAILABLE.
_AVX2 = 40
_AVX512F = 41


def _processor_with(*features: int) -> Callable[[int], bool]:
    return lambda feature: feature in features


def test_a_processor_with_avx2_and_no_avx512_takes_the_haswell_kernels() -> None:
    # Arrange
    environ: dict[str, str] = {}

    # Act
    configure_openblas_core(environ, _processor_with(_AVX2))

    # Assert
    assert environ == {"OPENBLAS_CORETYPE": "Haswell"}


@pytest.mark.parametrize(
    "features",
    [(_AVX2, _AVX512F), ()],
    ids=["with avx512", "without avx2"],
)
def test_any_other_processor_leaves_openblas_to_choose(features: tuple[int, ...]) -> None:
    # Arrange
    environ: dict[str, str] = {}

    # Act
    configure_openblas_core(environ, _processor_with(*features))

    # Assert
    assert environ == {}


def test_a_core_already_chosen_is_kept() -> None:
    # Arrange
    environ = {"OPENBLAS_CORETYPE": "Sandybridge"}

    # Act
    configure_openblas_core(environ, _processor_with(_AVX2))

    # Assert
    assert environ == {"OPENBLAS_CORETYPE": "Sandybridge"}


@pytest.mark.skipif(sys.platform != "win32", reason="only the Windows wheel needs it")
def test_the_solver_chooses_the_core_before_it_loads_highs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    calls: list[str] = []

    def configure(environ: object, has_processor_feature: object) -> None:
        assert environ is os.environ
        if sys.platform == "win32":
            assert has_processor_feature is _openblas_core.has_processor_feature
        calls.append("choose the core")

    def read_highs_algorithms() -> tuple[str, ...]:
        calls.append("load HiGHS")
        return ()

    monkeypatch.setattr(_openblas_core, "configure_openblas_core", configure)
    monkeypatch.setattr(solver, "_read_accepted_highs_algorithms", read_highs_algorithms)

    # Act
    solver.PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore()))

    # Assert
    assert calls == ["choose the core", "load HiGHS"]
