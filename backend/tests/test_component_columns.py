"""An aggregate must read the same stored component as the column beside it."""

from __future__ import annotations

from datetime import UTC, datetime

import tz_ps_pypsa
from tz_ps_models import (
    NetworkDocument,
    NetworkKey,
    NetworkRecord,
    SeriesAggregate,
    SeriesIdentity,
    TypeColumns,
    VersionId,
    VersionInfo,
)

from tz_ps_conductor.component_columns import ColumnsRequest, build_component_columns
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings

_WHEN = datetime(2026, 11, 27, tzinfo=UTC)


def _build_document(*spellings: str) -> NetworkDocument:
    """One Load named 'north' under each spelling, so two stored components share a name."""
    record = NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=_WHEN,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"), version_number=1, title="v1", created_at=_WHEN
        ),
    )
    document = {
        "components": [
            {"component_type": spelling, "name": "north", "bus": "elec"} for spelling in spellings
        ],
        "parameters": [],
    }
    return NetworkDocument(record, document, (), component_total=len(spellings))


def _read(
    document: NetworkDocument, series_type: str
) -> dict[str, dict[SeriesAggregate, float | None]]:
    request = ColumnsRequest(
        (TypeColumns("Load", frozenset({"p_set"})),), aggregates=(SeriesAggregate.MEAN,)
    )
    columns = build_component_columns(
        request,
        ComponentTypeSpellings.build_for_framework(tz_ps_pypsa.FRAMEWORK_NAME),
        document,
        {SeriesIdentity(series_type, "north", "p_set"): {SeriesAggregate.MEAN: 3.0}},
    )
    return {
        f"{identity.component_type}/{identity.component_name}": found
        for identity, found in columns.aggregates.items()
    }


def test_the_aggregate_of_a_stored_spelling_the_page_left_out_is_not_answered() -> None:
    # Arrange: the page keeps the declared 'Load', so the series of 'load' is another
    # component's.
    document = _build_document("Load", "load")

    # Act
    answered = _read(document, "load")

    # Assert
    assert answered == {}


def test_the_aggregate_of_the_stored_spelling_the_page_kept_is_answered() -> None:
    # Arrange
    document = _build_document("Load", "load")

    # Act
    answered = _read(document, "Load")

    # Assert
    assert answered == {"Load/north": {SeriesAggregate.MEAN: 3.0}}


def test_an_undeclared_spelling_the_page_kept_still_answers_its_aggregate() -> None:
    # Arrange: no declared spelling is stored, so the page keeps 'load' itself.
    document = _build_document("load")

    # Act
    answered = _read(document, "load")

    # Assert
    assert answered == {"Load/north": {SeriesAggregate.MEAN: 3.0}}
