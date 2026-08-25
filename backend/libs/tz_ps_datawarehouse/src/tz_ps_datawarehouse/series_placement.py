"""Whether a series' numbers leave the network document for parquet.

Asked on the way in only. A stored series records which form it took, so swapping a
placement never changes how anything already written reads, and a warehouse holding a
mix of forms is normal rather than something to migrate.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""


@dataclass(frozen=True)
class HeldSeries:
    """One series, and whose it is."""

    attribute: str
    component_type: str
    component_name: str
    length: int

    values: Sequence[Any] | None = None
    """The numbers, when the caller already holds them. None for a series a solve wrote
    to a file: its length is known without reading it, and whether to read it at all is
    what the placement decides."""


class SeriesPlacement(Protocol):
    """An implementer decides on the way in and is never asked on the way out.

    ``network`` is the document the series will be stored in, so a heuristic can weigh
    one series against the whole model rather than only against itself. It is the
    document as it stands, already in memory, so reading it costs nothing.

    A constant is never offered: one number is not a series. ``series.values`` is None
    when a solve wrote the numbers to a file, so an implementer that needs them must say
    what it does without them.
    """

    def belongs_in_parquet(self, series: HeldSeries, network: Mapping[str, Any]) -> bool: ...


@dataclass(frozen=True)
class LengthThreshold:
    """Anything longer than ``longer_than`` values goes to parquet.

    The threshold decides more than size: below it a changed number is a one-line diff,
    and above it the numbers are in a binary file that does not diff at all.
    """

    longer_than: int = DEFAULT_MAX_INLINE_SERIES_LENGTH

    def belongs_in_parquet(self, series: HeldSeries, network: Mapping[str, Any]) -> bool:
        return series.length > self.longer_than
