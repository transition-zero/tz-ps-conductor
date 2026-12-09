"""The series a write is about to store, for the figures worked out over it (#2801)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import numpy as np
from tz_ps_models import FloatArray, SeriesIdentity, SeriesSelection

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    SeriesReader,
    StoredSeries,
    build_parameter_identity,
    is_a_series,
)

_PARAMETERS = "parameters"
_VALUES = "values"


@dataclass(frozen=True)
class WrittenSeries:
    """The series the version a write is about to store will hold.

    No one field of a save names them: the document carries the short ones itself, the
    long ones are in memory or in the incoming parquet, and a series the version keeps
    from its parent is in the parent's. A figure that reads a series reads it from here.
    """

    document: Mapping[str, Any]
    series_values: Mapping[SeriesIdentity, FloatArray] | None = None
    incoming: SeriesReader | None = None
    carried_from: StoredSeries | None = None
    removed: frozenset[SeriesIdentity] = frozenset()
    kept_timesteps: Sequence[int] | None = None
    """The timesteps a slice keeps, which the parent's parquet still holds in full."""
    sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None
    """The series a renamed component's series takes its rows from, in the parent's."""

    def read(self, selection: SeriesSelection) -> dict[SeriesIdentity, FloatArray]:
        """Each source in turn, the nearest to this write first: a series this write
        carries replaces the one the parent's document still holds for it."""
        wanted = [
            identity for identity in self._list_identities() if selection.is_selected(identity)
        ]
        if not wanted:
            return {}
        found = {
            identity: array
            for identity in wanted
            if (array := (self.series_values or {}).get(identity)) is not None
        }
        for read in (self._read_incoming, self._read_inline_of, self._read_from_the_parent):
            missing = [identity for identity in wanted if identity not in found]
            if missing:
                found.update(read(missing))
        return found

    def _read_incoming(self, wanted: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        return {} if self.incoming is None else self.incoming.read_values(wanted)

    def _read_inline_of(self, wanted: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        inline = self._read_inline()
        return {
            identity: array for identity in wanted if (array := inline.get(identity)) is not None
        }

    def _list_identities(self) -> list[SeriesIdentity]:
        """The document names the series it carries itself, and a solver's topology
        document names none of the series it wrote: `build_output_document` leaves each one
        to the parquet, which the writer discovers after this runs. So the incoming reader
        is asked for its own identities as well."""
        held = [
            identity
            for parameter in self.document.get(_PARAMETERS) or []
            if is_a_series(parameter)
            if (identity := build_parameter_identity(parameter)) not in self.removed
        ]
        return list(
            dict.fromkeys(
                [*held, *(key for key in self._incoming_identities if key not in self.removed)]
            )
        )

    @cached_property
    def _incoming_identities(self) -> tuple[SeriesIdentity, ...]:
        """Read once: `read_lengths` groups over the whole parquet, and a figure's statement
        asks for values once for each component type and attribute it reads."""
        return () if self.incoming is None else tuple(self.incoming.read_lengths())

    def _read_inline(self) -> dict[SeriesIdentity, FloatArray]:
        """A series short enough to stay in the document holds its own numbers there."""
        return {
            build_parameter_identity(parameter): np.asarray(parameter[_VALUES], dtype=np.float64)
            for parameter in self.document.get(_PARAMETERS) or []
            if is_a_series(parameter) and parameter.get(_VALUES) is not None
        }

    def _read_from_the_parent(
        self, wanted: Sequence[SeriesIdentity]
    ) -> dict[SeriesIdentity, FloatArray]:
        if self.carried_from is None:
            return {}
        sources = {identity: (self.sources or {}).get(identity, identity) for identity in wanted}
        found = self.carried_from.read_values(list(sources.values()))
        kept = None if self.kept_timesteps is None else list(self.kept_timesteps)
        return {
            identity: array if kept is None else array[kept]
            for identity, source in sources.items()
            if (array := found.get(source)) is not None
        }


__all__ = ["WrittenSeries"]
