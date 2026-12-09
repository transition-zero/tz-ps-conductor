"""The views a network of a framework shows before anybody saves one.

A framework package ships them as a JSON document and reads it with
``load_starting_views``. A panel names the preset whose query it asks, rather than
repeating that preset's formula, and states only what the preset cannot know, such as how
many groups the panel keeps. So a change to a preset reaches the starting views with it.

Every drawing decision rides in ``display``, which nothing here reads.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from tz_ps_models.errors import UnknownStartingPresetError
from tz_ps_models.types import StorableText
from tz_ps_models.view import Display, Panel, PanelQuery, ViewContent, ViewPreset


class StartingPanel(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: Annotated[StorableText, Field(min_length=1)]
    preset: StorableText | None = None
    """None for a panel that asks no query, as a panel of a run's own facts does."""
    query: dict[str, JsonValue] = {}
    """Laid over the preset's query."""
    display: Display


class StartingView(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: StorableText
    display: Display
    panels: tuple[StartingPanel, ...]


class StartingViewDocument(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    views: tuple[StartingView, ...]
    """In the order the tabs open, so the first is the view a page opens on."""


def load_starting_views(path: Path, presets: Sequence[ViewPreset]) -> tuple[ViewContent, ...]:
    """Raises UnknownStartingPresetError for a panel naming a preset the framework does not
    declare, and pydantic's ValidationError for a document that does not parse."""
    document = StartingViewDocument.model_validate_json(path.read_text(encoding="utf-8"))
    by_id = {preset.id: preset for preset in presets}
    return tuple(_build_view(view, by_id) for view in document.views)


def _build_view(view: StartingView, presets: Mapping[str, ViewPreset]) -> ViewContent:
    return ViewContent(
        name=view.name,
        display=view.display,
        panels=tuple(_build_panel(panel, presets) for panel in view.panels),
    )


def _build_panel(panel: StartingPanel, presets: Mapping[str, ViewPreset]) -> Panel:
    return Panel(id=panel.id, query=_build_query(panel, presets), display=panel.display)


def _build_query(panel: StartingPanel, presets: Mapping[str, ViewPreset]) -> PanelQuery | None:
    if panel.preset is None:
        return None
    found = presets.get(panel.preset)
    if found is None:
        raise UnknownStartingPresetError(panel.id, panel.preset)
    return PanelQuery.model_validate({**found.query.model_dump(), **panel.query})
