from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ViewContent


def _build_text_panel(panel_id: str = "note", **changes: Any) -> dict[str, Any]:
    return {
        "id": panel_id,
        "kind": "text",
        "cols": 6,
        "rows": 2,
        "heading": "Heading",
        "note": "",
        **changes,
    }


def test_a_name_is_stored_without_the_white_space_at_its_ends() -> None:
    # Act
    content = ViewContent.model_validate({"name": "  Costs  ", "panels": []})

    # Assert
    assert content.name == "Costs"


def test_a_name_is_measured_as_sent_so_sixty_characters_between_two_spaces_is_too_long() -> None:
    # Act
    kept = ViewContent.model_validate({"name": " " + "x" * 58 + " ", "panels": []})
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"name": " " + "x" * 60 + " ", "panels": []})

    # Assert
    assert kept.name == "x" * 58


@pytest.mark.parametrize("name", ["", "   ", "x" * 61])
def test_a_name_of_no_character_or_more_than_sixty_is_refused(name: str) -> None:
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"name": name, "panels": []})


def test_a_forty_first_panel_is_refused() -> None:
    # Arrange
    panels = [_build_text_panel(f"note-{index}") for index in range(41)]

    # Act
    ViewContent.model_validate({"name": "Costs", "panels": panels[:40]})
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"name": "Costs", "panels": panels})


def test_two_panels_with_one_id_are_refused() -> None:
    with pytest.raises(ValidationError, match="panel ids are not unique"):
        ViewContent.model_validate(
            {"name": "Costs", "panels": [_build_text_panel(), _build_text_panel()]}
        )


@pytest.mark.parametrize(
    "changes",
    [{"cols": 5}, {"rows": 0}, {"rows": 25}, {"heading": "h" * 81}, {"note": "n" * 281}],
    ids=["a width off the grid", "no rows", "25 rows", "a long heading", "a long note"],
)
def test_a_panel_off_the_grid_or_over_its_text_limits_is_refused(changes: dict[str, Any]) -> None:
    # Act
    ViewContent.model_validate({"name": "Costs", "panels": [_build_text_panel()]})
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"name": "Costs", "panels": [_build_text_panel(**changes)]})


def test_a_panel_whose_formula_does_not_parse_is_kept_as_sent() -> None:
    # Arrange
    formula = {"id": "f", "name": "Broken", "expression": "sum(((", "unit": None}
    panel = {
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
    content = ViewContent.model_validate({"name": "Costs", "panels": [panel]})

    # Assert
    assert content.panels[0].model_dump(mode="json") == panel
