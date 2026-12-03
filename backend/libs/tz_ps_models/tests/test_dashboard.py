from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import DashboardContent


def _build_text_card(card_id: str = "note", **changes: Any) -> dict[str, Any]:
    return {
        "id": card_id,
        "kind": "text",
        "cols": 6,
        "rows": 2,
        "heading": "Heading",
        "note": "",
        **changes,
    }


def test_a_name_is_stored_without_the_white_space_at_its_ends() -> None:
    # Act
    content = DashboardContent.model_validate({"name": "  Costs  ", "cards": []})

    # Assert
    assert content.name == "Costs"


def test_a_name_is_measured_as_sent_so_sixty_characters_between_two_spaces_is_too_long() -> None:
    # Act
    kept = DashboardContent.model_validate({"name": " " + "x" * 58 + " ", "cards": []})
    with pytest.raises(ValidationError):
        DashboardContent.model_validate({"name": " " + "x" * 60 + " ", "cards": []})

    # Assert
    assert kept.name == "x" * 58


@pytest.mark.parametrize("name", ["", "   ", "x" * 61])
def test_a_name_of_no_character_or_more_than_sixty_is_refused(name: str) -> None:
    with pytest.raises(ValidationError):
        DashboardContent.model_validate({"name": name, "cards": []})


def test_a_forty_first_card_is_refused() -> None:
    # Arrange
    cards = [_build_text_card(f"note-{index}") for index in range(41)]

    # Act
    DashboardContent.model_validate({"name": "Costs", "cards": cards[:40]})
    with pytest.raises(ValidationError):
        DashboardContent.model_validate({"name": "Costs", "cards": cards})


def test_two_cards_with_one_id_are_refused() -> None:
    with pytest.raises(ValidationError, match="card ids are not unique"):
        DashboardContent.model_validate(
            {"name": "Costs", "cards": [_build_text_card(), _build_text_card()]}
        )


@pytest.mark.parametrize(
    "changes",
    [{"cols": 5}, {"rows": 0}, {"rows": 25}, {"heading": "h" * 81}, {"note": "n" * 281}],
    ids=["a width off the grid", "no rows", "25 rows", "a long heading", "a long note"],
)
def test_a_card_off_the_grid_or_over_its_text_limits_is_refused(changes: dict[str, Any]) -> None:
    # Act
    DashboardContent.model_validate({"name": "Costs", "cards": [_build_text_card()]})
    with pytest.raises(ValidationError):
        DashboardContent.model_validate({"name": "Costs", "cards": [_build_text_card(**changes)]})


def test_a_card_whose_formula_does_not_parse_is_kept_as_sent() -> None:
    # Arrange
    formula = {"id": "f", "name": "Broken", "expression": "sum(((", "unit": None}
    card = {
        "id": "broken",
        "kind": "metric",
        "cols": 3,
        "rows": 2,
        "label": "Broken",
        "source": {
            "kind": "formula",
            "component_type": None,
            "value": formula,
            "aggregate": "sum",
            "filter": None,
        },
        "trend": False,
    }

    # Act
    content = DashboardContent.model_validate({"name": "Costs", "cards": [card]})

    # Assert
    assert content.cards[0].model_dump(mode="json") == card
