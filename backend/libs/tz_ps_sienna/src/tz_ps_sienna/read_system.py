from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ReadSystem:
    """A Sienna system document as its JSON, and the bytes of the datasets of every series
    Composer carries rather than models, which the reader takes from the HDF5 file."""

    document: Mapping[str, Any]
    carried_series: bytes = b""
