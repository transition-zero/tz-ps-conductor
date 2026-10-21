"""InfraStore's content hash of a one-dimensional float64 array, which a series row names as
its ``uri`` and ``data_hash``.

The hash is SHA-256 over the dtype tag and a NUL, the rank and each dimension as
little-endian u64, then the elements in little-endian order, with every NaN folded to one
bit pattern (InfraStore ``docs/src/explanation/content-addressing.md``).
"""

from __future__ import annotations

import hashlib
import math
import struct
from collections.abc import Sequence
from typing import Final

_FLOAT64_TAG: Final = b"f64\0"


def hash_float_array(values: Sequence[float]) -> str:
    # Not checked against InfraStore: the NaN folded to is math.nan, the IEEE quiet NaN.
    held = [math.nan if math.isnan(v) else v for v in values] if _has_nan(values) else values
    digest = hashlib.sha256(_FLOAT64_TAG)
    digest.update(struct.pack("<QQ", 1, len(held)))
    digest.update(struct.pack(f"<{len(held)}d", *held))
    return digest.hexdigest()


def _has_nan(values: Sequence[float]) -> bool:
    return any(math.isnan(v) for v in values)
