"""``starting_views.composed.json`` is what the frontend composed for these presets when
the document was written. A panel the document joins differently would be prefilled under
a key no request asks for, and nothing in Python can compare itself with the TypeScript,
so the fixture stands in for it until the frontend reads the document instead."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest
from tz_ps_models import PanelQuery, ViewContent, ViewPreset
from tz_ps_models.errors import UnknownStartingPresetError
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import hash_value_query
from tz_ps_models.starting_views import load_starting_views
from tz_ps_pypsa import PyPSAFramework

_COMPOSED_PATH = Path(__file__).parent / "starting_views.composed.json"


def _read_composed() -> list[dict[str, Any]]:
    return cast("list[dict[str, Any]]", json.loads(_COMPOSED_PATH.read_text(encoding="utf-8")))


def _hash_of(query: PanelQuery | None) -> str | None:
    return None if query is None else hash_value_query(build_value_query(query))


def _build_document(panels: list[dict[str, Any]]) -> str:
    return json.dumps({"views": [{"name": "A view", "display": {}, "panels": panels}]})


@pytest.fixture
def views() -> tuple[ViewContent, ...]:
    return PyPSAFramework().starting_views


def test_every_starting_panel_asks_what_the_frontend_asked(views: tuple[ViewContent, ...]) -> None:
    # Arrange
    composed = _read_composed()

    # Act
    served = [[(panel.id, _hash_of(panel.query)) for panel in view.panels] for view in views]

    # Assert
    assert served == [
        [(panel["id"], _hash_of(_parse(panel["query"]))) for panel in view["panels"]]
        for view in composed
    ]


def _parse(query: dict[str, Any] | None) -> PanelQuery | None:
    return None if query is None else PanelQuery.model_validate(query)


def test_the_views_keep_the_order_and_the_names_the_frontend_drew(
    views: tuple[ViewContent, ...],
) -> None:
    # Act, Assert
    assert [view.name for view in views] == [view["name"] for view in _read_composed()]


def test_each_panel_keeps_the_drawing_settings_the_frontend_held(
    views: tuple[ViewContent, ...],
) -> None:
    # Act, Assert
    assert [[panel.display for panel in view.panels] for view in views] == [
        [panel["display"] for panel in view["panels"]] for view in _read_composed()
    ]


def test_a_panel_naming_no_preset_asks_no_query(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "starting_views.json"
    path.write_text(_build_document([{"id": "objective", "display": {}}]), encoding="utf-8")

    # Act
    [view] = load_starting_views(path, ())

    # Assert
    assert view.panels[0].query is None


def test_a_panel_naming_an_undeclared_preset_is_refused(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "starting_views.json"
    panels = [{"id": "a-panel", "preset": "no-such-preset", "display": {}}]
    path.write_text(_build_document(panels), encoding="utf-8")

    # Act, Assert
    with pytest.raises(UnknownStartingPresetError, match="no-such-preset"):
        load_starting_views(path, ())


def test_the_document_lays_its_query_over_the_preset(tmp_path: Path) -> None:
    # Arrange
    preset = ViewPreset(
        id="a-preset",
        title="A preset",
        query=PanelQuery(
            component_type="Generator", expression="Generator.p_nom", group_by=["carrier"]
        ),
    )
    path = tmp_path / "starting_views.json"
    panels = [
        {
            "id": "a-panel",
            "preset": "a-preset",
            "query": {"limits": {"carrier": {"count": 7}}},
            "display": {},
        }
    ]
    path.write_text(_build_document(panels), encoding="utf-8")

    # Act
    [view] = load_starting_views(path, (preset,))

    # Assert
    query = view.panels[0].query
    assert query is not None
    assert query.expression == "Generator.p_nom"
    assert query.limits["carrier"].count == 7
