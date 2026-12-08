"""Which value queries answer the plan already made, and which plan again.

Each plan here is a fresh object, so a query that answers the same object planned
nothing."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

import tz_ps_pypsa
from tz_ps_models import (
    NetworkDocument,
    NetworkKey,
    NetworkRecord,
    NetworkStatus,
    ValueQuery,
    VersionId,
    VersionInfo,
)

from tz_ps_conductor.planned_reads import PlannedReads

_WHEN = datetime(2026, 12, 7, tzinfo=UTC)

_QUERY = ValueQuery(expression="Generator.p_nom", group_by=("carrier",))


@dataclass(eq=False)
class _Plan:
    is_kept: bool = True
    entries: int = 1

    def can_be_kept(self) -> bool:
        return self.is_kept

    def calculate_component_entries(self) -> int:
        return self.entries


def _build_document(
    *,
    version: str = "1",
    status: NetworkStatus = NetworkStatus.NOT_RUN,
    component_total: int | None = None,
) -> NetworkDocument:
    record = NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=_WHEN,
        metadata={},
        version=VersionInfo(
            version_id=VersionId(version),
            version_number=1,
            title="v1",
            created_at=_WHEN,
            status=status,
        ),
    )
    return NetworkDocument(record, {}, (), component_total=component_total)


def _find(held: PlannedReads[_Plan], stored: NetworkDocument, query: ValueQuery = _QUERY) -> _Plan:
    return held.read_plan(stored, query, _Plan)


def test_a_query_asked_again_of_one_version_answers_the_plan_it_made() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()

    # Act
    first = _find(held, _build_document())
    second = _find(held, _build_document())

    # Assert
    assert first is second


def test_another_query_of_one_version_plans_again() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()
    first = _find(held, _build_document())

    # Act
    second = _find(held, _build_document(), ValueQuery(expression="Generator.p_nom"))

    # Assert
    assert first is not second


def test_the_first_version_plans_again_once_another_is_read() -> None:
    """One version is kept, so a read of a second drops every plan of the first."""
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()
    first = _find(held, _build_document(version="1"))
    _find(held, _build_document(version="2"))

    # Act
    again = _find(held, _build_document(version="1"))

    # Assert
    assert again is not first


def test_a_version_whose_status_moved_plans_again() -> None:
    """A plan reads whether the version is solved."""
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()
    first = _find(held, _build_document(status=NetworkStatus.NOT_RUN))

    # Act
    second = _find(held, _build_document(status=NetworkStatus.SUCCEEDED))

    # Assert
    assert first is not second


def test_a_plan_that_cannot_be_kept_is_made_on_every_request() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()

    def _plan() -> _Plan:
        return _Plan(is_kept=False)

    # Act
    first = held.read_plan(_build_document(), _QUERY, _plan)
    second = held.read_plan(_build_document(), _QUERY, _plan)

    # Assert
    assert first is not second


def test_a_document_holding_part_of_its_version_plans_again() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads()
    first = _find(held, _build_document(component_total=4))

    # Act
    second = _find(held, _build_document(component_total=4))

    # Assert
    assert first is not second


def test_the_oldest_query_plans_again_once_the_cap_is_reached() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads(largest_count=2)
    oldest = _find(held, _build_document(), ValueQuery(expression="Generator.p_nom"))
    kept = _find(held, _build_document(), ValueQuery(expression="Generator.marginal_cost"))
    _find(held, _build_document(), ValueQuery(expression="Generator.capital_cost"))

    # Act
    kept_again = _find(held, _build_document(), ValueQuery(expression="Generator.marginal_cost"))
    oldest_again = _find(held, _build_document(), ValueQuery(expression="Generator.p_nom"))

    # Assert
    assert oldest_again is not oldest
    assert kept_again is kept


def test_a_new_plan_leaves_the_plans_another_thread_reads_unchanged() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads(largest_count=2)
    _find(held, _build_document(), ValueQuery(expression="Generator.p_nom"))
    _find(held, _build_document(), ValueQuery(expression="Generator.marginal_cost"))
    assert held._held is not None
    read_by_another_thread = held._held[1]
    before = dict(read_by_another_thread)

    # Act
    _find(held, _build_document(), ValueQuery(expression="Generator.capital_cost"))

    # Assert
    assert read_by_another_thread == before


def test_the_oldest_plans_go_once_the_kept_plans_hold_too_many_components() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads(largest_entries=10)
    first = held.read_plan(
        _build_document(), ValueQuery(expression="Generator.p_nom"), lambda: _Plan(entries=4)
    )
    second = held.read_plan(
        _build_document(),
        ValueQuery(expression="Generator.marginal_cost"),
        lambda: _Plan(entries=4),
    )
    held.read_plan(
        _build_document(), ValueQuery(expression="Generator.capital_cost"), lambda: _Plan(entries=4)
    )

    # Act
    second_again = _find(held, _build_document(), ValueQuery(expression="Generator.marginal_cost"))
    first_again = _find(held, _build_document(), ValueQuery(expression="Generator.p_nom"))

    # Assert
    assert second_again is second
    assert first_again is not first


def test_a_plan_that_holds_more_components_than_the_limit_is_not_kept() -> None:
    # Arrange
    held: PlannedReads[_Plan] = PlannedReads(largest_entries=10)
    large = held.read_plan(_build_document(), _QUERY, lambda: _Plan(entries=11))

    # Act
    planned_again = _find(held, _build_document())

    # Assert
    assert planned_again is not large
