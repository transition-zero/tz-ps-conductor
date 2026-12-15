"""``starting_views.composed.json`` is what the frontend composed for this framework when
the document was written. Calliope declares no view preset, so both cards report a run's
own facts and neither asks a query."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import ViewContent

_COMPOSED_PATH = Path(__file__).parent / "starting_views.composed.json"


def _read_composed() -> list[dict[str, Any]]:
    return cast("list[dict[str, Any]]", json.loads(_COMPOSED_PATH.read_text(encoding="utf-8")))


@pytest.fixture
def views() -> tuple[ViewContent, ...]:
    return CalliopeFramework().starting_views.views


def test_the_views_keep_the_order_and_the_names_the_frontend_drew(
    views: tuple[ViewContent, ...],
) -> None:
    # Act, Assert
    assert [view.name for view in views] == [view["name"] for view in _read_composed()]


def test_each_panel_asks_no_query_and_keeps_the_drawing_the_frontend_held(
    views: tuple[ViewContent, ...],
) -> None:
    # Act, Assert
    assert [
        [(panel.id, panel.query, panel.display) for panel in view.panels] for view in views
    ] == [
        [(panel["id"], panel["query"], panel["display"]) for panel in view["panels"]]
        for view in _read_composed()
    ]
