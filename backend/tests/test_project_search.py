"""The Python API's searches across networks and versions, which the warehouse's search
port serves."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime

import pytest
from tz_ps_datawarehouse import SearchNotSupportedError
from tz_ps_models import (
    Comparison,
    Edge,
    EdgeQuery,
    NetworkKey,
    ValueCondition,
    VersionId,
    VersionInfo,
    VersionMatch,
    VersionQuery,
)

from tz_ps_composer import Project
from tz_ps_composer.dependencies import get_series_staging_space, get_warehouse
from tz_ps_composer.project import ProjectFactory

MATCH = VersionMatch(
    key=NetworkKey(project="acme", name="baseline"),
    version=VersionInfo(
        version_id=VersionId("2"), version_number=2, title="edit", created_at=datetime.now(UTC)
    ),
)
EDGE = Edge(component_type="Line", name="north-south", bus0="north", bus1="south")


class _RecordingSearch:
    def __init__(self) -> None:
        self.queries: list[VersionQuery | EdgeQuery] = []

    def list_matching_versions(self, query: VersionQuery) -> list[VersionMatch]:
        self.queries.append(query)
        return [MATCH]

    def list_edges(self, query: EdgeQuery) -> list[Edge]:
        self.queries.append(query)
        return [EDGE]


def _build_factory(search: _RecordingSearch) -> ProjectFactory:
    warehouse = replace(get_warehouse(), search=search)
    return Project.build_factory(warehouse, get_series_staging_space())


def test_a_search_answers_what_the_warehouse_found_for_the_query() -> None:
    # Arrange
    search = _RecordingSearch()
    query = VersionQuery(conditions=(ValueCondition("p_nom", Comparison.GREATER, 500.0),))

    # Act
    found = _build_factory(search).list_matching_versions(query)

    # Assert
    assert (found, search.queries) == ([MATCH], [query])


def test_a_project_asks_for_the_edges_of_its_own_network() -> None:
    # Arrange
    search = _RecordingSearch()
    project = _build_factory(search).create("acme")

    # Act
    edges = project.list_edges("baseline", ["north", "south"], version_id=VersionId("2"))

    # Assert
    asked = EdgeQuery(
        NetworkKey(project="acme", name="baseline"), frozenset({"north", "south"}), VersionId("2")
    )
    assert (edges, search.queries) == ([EDGE], [asked])


def test_a_search_on_a_warehouse_without_sql_is_refused() -> None:
    """The default warehouse is a git one."""
    with pytest.raises(SearchNotSupportedError):
        Project.list_matching_versions(VersionQuery())
