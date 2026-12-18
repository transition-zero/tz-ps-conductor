"""What a person's series change must satisfy before it becomes a version.

A solve's series are filtered rather than refused: a solver that reports a component the
network no longer holds has its series dropped, because the solve still produced
results. A person's change is the other way round. A person who names a component that is not
there, an attribute that cannot vary, or a length that does not fit the time axis has
sent the wrong file, and writing part of it would leave them guessing which part landed.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from typing import Any

from tz_ps_models import (
    DimensionType,
    FloatArray,
    Framework,
    NetworkDimension,
    NetworkKey,
    NulCharacterError,
    SeriesIdentity,
    is_writable_outside_a_solve,
    list_component_keys,
    validate_storable_text,
)
from tz_ps_models.dimensions import find_written_member_problem
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeries,
    ParquetSeriesReader,
)
from tz_ps_datawarehouse.errors import RefusedSeries, SeriesChangeRefusedError

_FRAMEWORK_NAME = "framework_name"

_TIMESTEPS = "timesteps"

_DIMENSIONS = "dimensions"


@dataclass(frozen=True)
class _NetworkFacts:
    components: set[tuple[str, str]]
    framework_name: str
    timestep_count: int
    dimensions: tuple[NetworkDimension, ...]
    dimension_types: tuple[DimensionType, ...]

    @classmethod
    def build_from_document(cls, document: Mapping[str, Any]) -> _NetworkFacts:
        framework_name = str(document.get(_FRAMEWORK_NAME, ""))
        return cls(
            components=list_component_keys(document),
            framework_name=framework_name,
            timestep_count=len(document.get(_TIMESTEPS) or ()),
            dimensions=tuple(
                NetworkDimension.model_validate(held) for held in document.get(_DIMENSIONS) or ()
            ),
            dimension_types=(
                Framework.get(framework_name).dimension_types
                if Framework.is_registered(framework_name)
                else ()
            ),
        )


@dataclass(frozen=True)
class ValidatedSeriesReader:
    """A change's parquet, with its series read once and validated against the document
    they are written onto.

    ``build_version_with_incoming_series`` asks its reader for the lengths and tags the
    document from that answer, so the merge has to see exactly what was validated.
    """

    reader: ParquetSeriesReader
    lengths: dict[SeriesIdentity, int]

    @classmethod
    def build_for_document(
        cls,
        key: NetworkKey,
        document: Mapping[str, Any],
        reader: ParquetSeriesReader,
        removed_series: frozenset[SeriesIdentity],
    ) -> ValidatedSeriesReader:
        """Raises SeriesChangeRefusedError, naming every refused write and removal."""
        facts = _NetworkFacts.build_from_document(document)
        lengths = _read_validated_lengths(key, facts, reader, removed_series)
        return cls(reader, lengths)

    @property
    def parquet(self) -> StoredObject:
        return self.reader.parquet

    @property
    def max_inline_length(self) -> int | None:
        return self.reader.max_inline_length

    def read_lengths(self) -> dict[SeriesIdentity, int]:
        return self.lengths

    def read_incomplete_series(self) -> dict[SeriesIdentity, IncompleteSeries]:
        return self.reader.read_incomplete_series()

    def build_narrowed(self, kept: AbstractSet[SeriesIdentity]) -> ValidatedSeriesReader:
        """The series outside ``kept`` stay in the parquet, and no write copies them."""
        return ValidatedSeriesReader(
            self.reader,
            {identity: length for identity, length in self.lengths.items() if identity in kept},
        )

    def read_values(self, identities: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        return self.reader.read_values(identities)


def _read_validated_lengths(
    key: NetworkKey,
    facts: _NetworkFacts,
    reader: ParquetSeriesReader,
    removed_series: frozenset[SeriesIdentity],
) -> dict[SeriesIdentity, int]:
    try:
        lengths = reader.read_lengths()
    except MisindexedSeriesError as misindexed:
        raise build_misindexed_refusal(key, misindexed) from misindexed
    _validate_lengths(key, facts, lengths, removed_series)
    return lengths


def build_misindexed_refusal(
    key: NetworkKey, misindexed: MisindexedSeriesError
) -> SeriesChangeRefusedError:
    return SeriesChangeRefusedError(
        key, [RefusedSeries(series.identity, series.reason) for series in misindexed.misindexed]
    )


class UnstorableSeriesError(ValueError):
    """Series whose identity holds the NUL character, found before a PostgreSQL backend
    stages a row, because the database refuses the row itself."""

    def __init__(self, unstorable: Sequence[RefusedSeries]) -> None:
        super().__init__(f"{len(unstorable)} series hold the NUL character")
        self.unstorable = tuple(unstorable)


def validate_storable_series(identities: Iterable[SeriesIdentity]) -> None:
    unstorable = [
        refusal
        for identity in sorted(identities)
        if (refusal := _find_unstorable_refusal(identity)) is not None
    ]
    if unstorable:
        raise UnstorableSeriesError(unstorable)


def build_unstorable_refusal(
    key: NetworkKey, unstorable: UnstorableSeriesError
) -> SeriesChangeRefusedError:
    return SeriesChangeRefusedError(key, list(unstorable.unstorable))


def validate_series_lengths(
    key: NetworkKey,
    document: Mapping[str, Any],
    lengths: Mapping[SeriesIdentity, int],
    removed_series: frozenset[SeriesIdentity],
) -> None:
    """For lengths already read, and found indexed 0 to n-1. Raises
    SeriesChangeRefusedError, naming every refused write and removal."""
    _validate_lengths(key, _NetworkFacts.build_from_document(document), lengths, removed_series)


def _validate_lengths(
    key: NetworkKey,
    facts: _NetworkFacts,
    lengths: Mapping[SeriesIdentity, int],
    removed_series: frozenset[SeriesIdentity],
) -> None:
    refused = [
        refusal
        for identity in sorted(lengths)
        if (refusal := _build_refusal(facts, identity, lengths[identity])) is not None
    ]
    refused.extend(_list_removal_refusals(facts, removed_series))
    refused.extend(_list_written_and_removed_refusals(lengths, removed_series))
    if refused:
        raise SeriesChangeRefusedError(key, refused)


def _list_written_and_removed_refusals(
    lengths: Mapping[SeriesIdentity, int], removed_series: frozenset[SeriesIdentity]
) -> list[RefusedSeries]:
    """Kept, the write would win over the removal for a series stored in parquet and lose
    to it for one stored inline."""
    return [
        RefusedSeries(identity, "the change both writes and removes this series")
        for identity in sorted(removed_series & lengths.keys())
    ]


def _list_removal_refusals(
    facts: _NetworkFacts, removed_series: frozenset[SeriesIdentity]
) -> list[RefusedSeries]:
    return [
        _build_absent_component_refusal(identity)
        for identity in sorted(removed_series)
        if (identity.component_type, identity.component_name) not in facts.components
    ]


def _build_absent_component_refusal(identity: SeriesIdentity) -> RefusedSeries:
    return RefusedSeries(
        identity,
        f"{identity.component_type} {identity.component_name!r} is not a component of this network",
    )


def _build_refusal(
    facts: _NetworkFacts, identity: SeriesIdentity, length: int
) -> RefusedSeries | None:
    component_type, component_name, attribute = identity
    if (component_type, component_name) not in facts.components:
        return _build_absent_component_refusal(identity)
    if (unstorable := _find_unstorable_refusal(identity)) is not None:
        return unstorable
    if not is_writable_outside_a_solve(component_type, attribute, facts.framework_name):
        return RefusedSeries(
            identity, f"a {component_type} takes no series for {attribute!r} outside a solve"
        )
    member_problem = find_written_member_problem(attribute, facts.dimensions, facts.dimension_types)
    if member_problem is not None:
        return RefusedSeries(identity, member_problem)
    if length != facts.timestep_count:
        return RefusedSeries(
            identity,
            f"the series holds {length} value(s) and this network has "
            f"{facts.timestep_count} timestep(s)",
        )
    return None


def _find_unstorable_refusal(identity: SeriesIdentity) -> RefusedSeries | None:
    try:
        for text in identity:
            validate_storable_text(text)
    except NulCharacterError as refusal:
        return RefusedSeries(identity, str(refusal))
    return None
