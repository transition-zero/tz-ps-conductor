from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import PanelQuery, ViewContent


def _build_text_panel(panel_id: str = "note", **changes: Any) -> dict[str, Any]:
    return {"id": panel_id, "query": None, "display": {"kind": "text"}, **changes}


def test_a_name_is_stored_without_the_white_space_at_its_ends() -> None:
    # Act
    content = ViewContent.model_validate({"display": {}, "name": "  Costs  ", "panels": []})

    # Assert
    assert content.name == "Costs"


def test_a_name_is_measured_as_sent_so_sixty_characters_between_two_spaces_is_too_long() -> None:
    # Act
    kept = ViewContent.model_validate({"display": {}, "name": " " + "x" * 58 + " ", "panels": []})
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"display": {}, "name": " " + "x" * 60 + " ", "panels": []})

    # Assert
    assert kept.name == "x" * 58


@pytest.mark.parametrize("name", ["", "   ", "x" * 61])
def test_a_name_of_no_character_or_more_than_sixty_is_refused(name: str) -> None:
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"display": {}, "name": name, "panels": []})


def test_a_forty_first_panel_is_refused() -> None:
    # Arrange
    panels = [_build_text_panel(f"note-{index}") for index in range(41)]

    # Act
    ViewContent.model_validate({"display": {}, "name": "Costs", "panels": panels[:40]})
    with pytest.raises(ValidationError):
        ViewContent.model_validate({"display": {}, "name": "Costs", "panels": panels})


def test_two_panels_with_one_id_are_refused() -> None:
    with pytest.raises(ValidationError, match="panel ids are not unique"):
        ViewContent.model_validate(
            {"display": {}, "name": "Costs", "panels": [_build_text_panel(), _build_text_panel()]}
        )


def test_a_panel_whose_formula_does_not_parse_is_kept_as_sent() -> None:
    # Arrange
    panel = _build_text_panel(query={"component_type": None, "expression": "sum((("})

    # Act
    content = ViewContent.model_validate({"display": {}, "name": "Costs", "panels": [panel]})

    # Assert
    assert content.panels[0].query is not None
    assert content.panels[0].query.expression == "sum((("


def test_a_query_of_expressions_is_written_without_an_empty_expression() -> None:
    # Arrange
    query = {"expressions": ["Generator.p_nom", "supply(Generator)"], "group_by": ["carrier"]}

    # Act
    written = PanelQuery.model_validate(query).model_dump(mode="json")

    # Assert
    assert "expression" not in written
    assert PanelQuery.model_validate(written).expressions == query["expressions"]
