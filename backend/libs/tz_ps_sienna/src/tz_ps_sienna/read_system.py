from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ReadSystem:
    """A Sienna system document as its JSON, the values of each modelled series by the
    content hash its row's ``uri`` gives, and the bytes of an HDF5 file holding the arrays
    of every carried series but a forecast view that follows a modelled series."""

    document: Mapping[str, Any]
    carried_series: bytes = b""
    series_values: Mapping[str, tuple[float, ...]] = field(default_factory=dict)
