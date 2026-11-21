"""The OpenBLAS in HiGHS 1.16.0's Windows ``highs_extras.dll`` has ZEN kernels built with
AVX-512, which an AMD Zen 1 to 3 processor lacks, so HiPO dies there with an illegal
instruction (#2390). Its Haswell kernels use no AVX-512."""

from __future__ import annotations

import sys
from collections.abc import Callable, MutableMapping

_CORE_VARIABLE = "OPENBLAS_CORETYPE"

# IsProcessorFeaturePresent's PF_AVX2_INSTRUCTIONS_AVAILABLE and
# PF_AVX512F_INSTRUCTIONS_AVAILABLE.
_AVX2 = 40
_AVX512F = 41


def configure_openblas_core(
    environ: MutableMapping[str, str], has_processor_feature: Callable[[int], bool]
) -> None:
    """OpenBLAS reads the variable once, when its library loads, and a solve process inherits
    it, so this must run before the first ``import highspy``."""
    if _CORE_VARIABLE in environ:
        return
    if has_processor_feature(_AVX2) and not has_processor_feature(_AVX512F):
        environ[_CORE_VARIABLE] = "Haswell"


if sys.platform == "win32":
    import ctypes

    def has_processor_feature(feature: int) -> bool:
        return bool(ctypes.windll.kernel32.IsProcessorFeaturePresent(feature))
