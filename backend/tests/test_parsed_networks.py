"""Which reads answer the version's model already parsed, and which parse it again.

A read that answers the same object parsed nothing, and a read that answers another object
parsed that network again."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import tz_ps_pypsa
from tz_ps_models import NetworkDocument, NetworkKey, NetworkRecord, VersionId, VersionInfo

from tz_ps_conductor.parsed_networks import ParsedNetworks

_WHEN = datetime(2026, 12, 3, tzinfo=UTC)


def _build_document(
    *names: str,
    version: str = "1",
    network: str = "baseline",
    component_total: int | None = None,
) -> NetworkDocument:
    record = NetworkRecord(
        key=NetworkKey(project="acme", name=network),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=_WHEN,
        metadata={},
        version=VersionInfo(
            version_id=VersionId(version), version_number=1, title="v1", created_at=_WHEN
        ),
    )
    document: dict[str, Any] = {
        "name": network,
        "project_name": "acme",
        "framework_name": tz_ps_pypsa.FRAMEWORK_NAME,
        "timesteps": [],
        "components": [{"component_type": "Bus", "name": name} for name in names],
        "parameters": [],
    }
    return NetworkDocument(record, document, (), component_total=component_total)


def test_a_second_read_of_one_version_answers_the_model_it_parsed() -> None:
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north"))
    second = held.read_model(_build_document("north"))

    # Assert
    assert first is second


def test_a_read_of_another_version_parses_again() -> None:
    """A version id names one set of components, so a new id is a new network to read."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north", version="1"))
    second = held.read_model(_build_document("north", "south", version="2"))

    # Assert
    assert first is not second
    assert [component.name for component in second.list_components("Bus")] == ["north", "south"]


def test_a_read_of_another_network_under_one_version_id_parses_again() -> None:
    """Each network numbers its own versions, so two networks both hold a version 1."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north"))
    second = held.read_model(_build_document("north", network="elsewhere"))

    # Assert
    assert first is not second


def test_the_first_version_is_parsed_again_once_another_is_read() -> None:
    """One version is kept, so reading a second drops the first rather than holding both."""
    # Arrange
    held = ParsedNetworks()
    first = held.read_model(_build_document("north", version="1"))

    # Act
    held.read_model(_build_document("north", version="2"))
    again = held.read_model(_build_document("north", version="1"))

    # Assert
    assert again is not first


def test_a_document_holding_part_of_its_version_is_parsed_again() -> None:
    """A read with a component selection answers some of the version's components under the
    version's own id, so nothing tells it apart from the whole of it."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north", component_total=2))
    second = held.read_model(_build_document("north", component_total=2))

    # Assert
    assert first is not second


def test_a_network_of_more_components_than_the_cap_is_parsed_again() -> None:
    # Arrange
    held = ParsedNetworks(largest_components=1)

    # Act
    first = held.read_model(_build_document("north", "south"))
    second = held.read_model(_build_document("north", "south"))

    # Assert
    assert first is not second


def test_a_network_of_the_cap_exactly_answers_the_model_it_parsed() -> None:
    # Arrange
    held = ParsedNetworks(largest_components=2)

    # Act
    first = held.read_model(_build_document("north", "south"))
    second = held.read_model(_build_document("north", "south"))

    # Assert
    assert first is second
