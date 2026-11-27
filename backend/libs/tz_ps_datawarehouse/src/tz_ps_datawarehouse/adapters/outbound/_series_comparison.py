"""Which series of a person's change differ from what the version it builds on holds.

Only the series the change names are read: an inline one from the document, which holds
its numbers already, and one held apart through DuckDB, so none of its numbers becomes a
Python object.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
from tz_ps_models import SeriesIdentity
from tz_ps_models.float_array import build_float_array

from tz_ps_datawarehouse.adapters.outbound._series_change_validation import (
    ValidatedSeriesReader,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    build_parameter_identity,
    is_a_series,
    is_held_apart,
    read_series_length,
    read_unchanged_series,
)

_PARAMETERS = "parameters"

_COMPONENTS = "components"


@dataclass(frozen=True)
class SeriesComparison:
    changed: frozenset[SeriesIdentity]
    unchanged: frozenset[SeriesIdentity]


def read_series_comparison(
    document: Mapping[str, Any],
    reader: ValidatedSeriesReader,
    held_apart: StoredSeries | None,
    removed_series: frozenset[SeriesIdentity],
    sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
) -> SeriesComparison:
    """``document`` is the stored document the change builds on, and ``held_apart`` its
    parquet, where a series of ``sources`` is held under the series it names. A removal
    also drops a component's own field for that attribute, so one that finds a field
    changes the version though no series was held."""
    parameters = {
        build_parameter_identity(parameter): parameter
        for parameter in document.get(_PARAMETERS) or []
    }
    fields = _build_component_fields(document)
    unchanged = {
        identity
        for identity in removed_series
        if identity not in parameters and not _holds_a_field(fields, identity)
    }
    held = {
        identity: parameters[identity]
        for identity, length in reader.lengths.items()
        if _holds_the_same_shape(parameters.get(identity), length)
    }
    inline = sorted(
        identity for identity, parameter in held.items() if not is_held_apart(parameter)
    )
    unchanged |= _list_equal_inline(reader, inline, held)
    apart = sorted(identity for identity, parameter in held.items() if is_held_apart(parameter))
    if apart and held_apart is not None:
        unchanged |= read_unchanged_series(
            held_apart, reader.parquet, apart, reader.reader.limits, sources
        )
    named = set(reader.lengths) | removed_series
    return SeriesComparison(frozenset(named - unchanged), frozenset(unchanged))


def build_removals_dropping_values(
    parent: Mapping[str, Any],
    document: Mapping[str, Any],
    removed_series: frozenset[SeriesIdentity],
) -> frozenset[SeriesIdentity]:
    """The removals that also drop the component's own value for their attribute, as every
    removal does unless the version's components change set that value: ``document``,
    built from ``parent`` by that change, holding another value than ``parent`` does. The
    change has then already replaced the series with it."""
    before = _OwnValues.build(parent)
    after = _OwnValues.build(document)
    return frozenset(
        identity
        for identity in removed_series
        if (value := after.find(identity)) is None or value == before.find(identity)
    )


@dataclass(frozen=True)
class _OwnValues:
    fields: dict[tuple[str, str], dict[str, Any]]
    parameters: dict[SeriesIdentity, dict[str, Any]]

    @classmethod
    def build(cls, document: Mapping[str, Any]) -> _OwnValues:
        return cls(
            _build_component_fields(document),
            {
                build_parameter_identity(parameter): parameter
                for parameter in document.get(_PARAMETERS) or []
                if not is_a_series(parameter)
            },
        )

    def find(self, identity: SeriesIdentity) -> object:
        """A constant or a curve is a parameter, and any other value a field."""
        parameter = self.parameters.get(identity)
        if parameter is not None:
            return parameter
        component = self.fields.get((identity.component_type, identity.component_name), {})
        return component.get(identity.attribute)


def _build_component_fields(document: Mapping[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    return {
        (str(component.get("component_type", "")), str(component.get("name", ""))): component
        for component in document.get(_COMPONENTS) or []
    }


def _holds_a_field(
    fields: Mapping[tuple[str, str], Mapping[str, Any]], identity: SeriesIdentity
) -> bool:
    component = fields.get((identity.component_type, identity.component_name), {})
    return component.get(identity.attribute) is not None


def _holds_the_same_shape(parameter: dict[str, Any] | None, length: int) -> bool:
    return (
        parameter is not None and is_a_series(parameter) and read_series_length(parameter) == length
    )


def _list_equal_inline(
    reader: ValidatedSeriesReader,
    identities: Sequence[SeriesIdentity],
    held: Mapping[SeriesIdentity, dict[str, Any]],
) -> set[SeriesIdentity]:
    incoming = reader.read_values(identities)
    return {
        identity
        for identity in identities
        if identity in incoming
        and np.array_equal(
            incoming[identity],
            build_float_array(held[identity].get("values") or ()),
            equal_nan=True,
        )
    }
