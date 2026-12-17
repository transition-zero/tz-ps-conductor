"""An aggregate must read the same stored component as the column beside it."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import NoReturn

import pytest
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

from tz_ps_conductor import component_columns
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


def _refuse_work_for_labels(*_arguments: object) -> NoReturn:
    raise AssertionError("a read with no coordinate did work that only a read by label needs")


def test_a_read_with_no_coordinate_does_no_work_for_labels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    for name in (
        "build_effective_names",
        "build_member_value",
        "find_member_family",
        "_build_valued_names",
        "_list_components_read_from_a_member",
    ):
        monkeypatch.setattr(component_columns, name, _refuse_work_for_labels)
    request = ColumnsRequest((TypeColumns("Load", frozenset({"bus", "p_set"})),))

    # Act
    columns = build_component_columns(
        request,
        ComponentTypeSpellings.build_for_framework(tz_ps_pypsa.FRAMEWORK_NAME),
        _build_document("Load"),
        {},
    )

    # Assert
    (section,) = columns.sections
    assert section.columns == {"bus": ["elec"], "p_set": [None]}
    assert section.members == {}


def test_a_request_with_coordinates_is_hashable() -> None:
    types = (TypeColumns("Load", frozenset({"p_set"})),)

    requests = {
        ColumnsRequest(types, coordinates={"scenario": "high"}),
        ColumnsRequest(types, coordinates={"scenario": "high"}),
        ColumnsRequest(types, coordinates={"scenario": "low"}),
        ColumnsRequest(types),
    }

    assert len(requests) == 3
