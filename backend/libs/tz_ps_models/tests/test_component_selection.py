from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from operator import methodcaller

import pytest
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentSelection,
    InvalidComponentSelectionError,
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkNoSeries,
    NetworkRecord,
    PartialNetworkError,
    VersionId,
    VersionInfo,
    parse_network_no_series,
)

# No package registers it, so the component loads as a generic one whatever ran before.
UNREGISTERED_FRAMEWORK = "component-selection-test-framework"

KEYS = (
    ComponentKey("wind", "Generator"),
    ComponentKey("gas", "Generator"),
    ComponentKey("Gas_2", "generator"),
    ComponentKey("ｇａｓ_3", "Generator"),
    ComponentKey("gas", "Bus"),
)


def test_a_page_is_cut_from_the_matches_in_code_point_order() -> None:
    # Act
    page = ComponentSelection("Generator", limit=2, offset=1).build_page(KEYS)

    # Assert
    assert page.keys == (ComponentKey("gas", "Generator"), ComponentKey("wind", "Generator"))
    assert page.total == 4


def test_the_type_matches_whatever_its_case_and_surrounding_spaces() -> None:
    # Act
    page = ComponentSelection(" GENERATOR ").build_page(KEYS)

    # Assert
    assert ComponentKey("Gas_2", "generator") in page.keys
    assert page.total == 4


def test_the_prefix_matches_full_width_and_half_width_forms_of_any_case() -> None:
    # Act
    page = ComponentSelection("Generator", name_prefix="GAS").build_page(KEYS)

    # Assert
    assert page.keys == (
        ComponentKey("Gas_2", "generator"),
        ComponentKey("gas", "Generator"),
        ComponentKey("ｇａｓ_3", "Generator"),
    )


def test_an_offset_past_the_end_answers_no_key_and_the_total() -> None:
    # Act
    page = ComponentSelection("Generator", limit=10, offset=10).build_page(KEYS)

    # Assert
    assert (page.keys, page.total) == ((), 4)


@pytest.mark.parametrize(
    ("limit", "offset"), [(None, -2), (0, 0), (-1, 0)], ids=["offset", "zero", "negative"]
)
def test_a_selection_refuses_a_negative_offset_or_a_limit_below_one(
    limit: int | None, offset: int
) -> None:
    # Act / Assert
    with pytest.raises(InvalidComponentSelectionError):
        ComponentSelection("Generator", limit=limit, offset=offset)


def _page_of_a_network() -> NetworkDocument:
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=UNREGISTERED_FRAMEWORK
    )
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    when = datetime(2026, 10, 28, tzinfo=UTC)
    record = NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name=UNREGISTERED_FRAMEWORK,
        created_at=when,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"), version_number=1, title="v1", created_at=when
        ),
    )
    return NetworkDocument(record, network.model_dump(mode="json"), (), component_total=1)


@pytest.mark.parametrize(
    "question",
    [
        methodcaller("list_referrers", "Generator", "gas"),
        methodcaller("list_dependents", "Generator", "gas"),
        methodcaller("build_reference_index"),
    ],
    ids=["list_referrers", "list_dependents", "build_reference_index"],
)
def test_a_page_refuses_a_question_about_the_whole_network(
    question: Callable[[NetworkNoSeries], object],
) -> None:
    # Arrange
    page = parse_network_no_series(_page_of_a_network())

    # Act / Assert
    with pytest.raises(PartialNetworkError):
        question(page)


def test_a_whole_network_on_a_framework_nothing_registers_refers_to_nothing() -> None:
    # Arrange
    whole = parse_network_no_series(replace(_page_of_a_network(), component_total=None))

    # Act
    index = whole.build_reference_index()

    # Assert
    assert index.list_referrers(ComponentKey("gas", "Generator")) == []
