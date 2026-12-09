from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_solver_support.openblas_core import configure_openblas_core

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
