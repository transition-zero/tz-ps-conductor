"""The views a network of a framework shows before anybody saves one.

A framework package ships them as a JSON document and reads it with
``load_starting_views``. A panel names the preset whose query it asks, rather than
repeating that preset's formula, and states only what the preset cannot know, such as how
many groups the panel keeps. So a change to a preset reaches the starting views with it.

Every drawing decision rides in ``display``, which nothing here reads.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Final

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from tz_ps_models.errors import UnknownStartingPresetError
from tz_ps_models.grouped_values import TIME_KEY
from tz_ps_models.snapshot_windows import TimeBuckets, build_opening_time_window
from tz_ps_models.types import StorableText
from tz_ps_models.view import Display, Panel, PanelQuery, ViewContent, ViewPreset


class StartingPanel(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: Annotated[StorableText, Field(min_length=1)]
    preset: StorableText | None = None
    """None for a panel that asks no query, as a panel of a run's own facts does."""
    query: dict[str, JsonValue] = {}
    """Laid over the preset's query."""
    time_buckets: TimeBuckets = TimeBuckets.PER_SNAPSHOT
    """How wide one plotted point is, for a panel whose first group key is the time axis."""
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


def load_starting_views(path: Path, presets: Sequence[ViewPreset]) -> StartingViews:
    """Raises UnknownStartingPresetError for a panel naming a preset the framework does not
    declare, and pydantic's ValidationError for a document that does not parse."""
    document = StartingViewDocument.model_validate_json(path.read_text(encoding="utf-8"))
    return StartingViews(document, presets)


class StartingViews:
    """A framework's starting views, in the order the tabs open.

    ``views`` leaves a panel over a time axis without its window, because the window is
    worked out from the network's own timesteps; ``build_for_timesteps`` fills it in.
    """

    def __init__(self, document: StartingViewDocument, presets: Sequence[ViewPreset]) -> None:
        self._document = document
        self._presets = {preset.id: preset for preset in presets}
        for view in document.views:
            for panel in view.panels:
                self._get_preset_of(panel)

    @property
    def views(self) -> tuple[ViewContent, ...]:
        return self.build_for_timesteps(())

    def build_for_timesteps(self, timesteps: Sequence[str]) -> tuple[ViewContent, ...]:
        return tuple(self._build_view(view, timesteps) for view in self._document.views)

    def _build_view(self, view: StartingView, timesteps: Sequence[str]) -> ViewContent:
        return ViewContent(
            name=view.name,
            display=view.display,
            panels=tuple(self._build_panel(panel, timesteps) for panel in view.panels),
        )

    def _build_panel(self, panel: StartingPanel, timesteps: Sequence[str]) -> Panel:
        return Panel(id=panel.id, query=self._build_query(panel, timesteps), display=panel.display)

    def _build_query(self, panel: StartingPanel, timesteps: Sequence[str]) -> PanelQuery | None:
        found = self._get_preset_of(panel)
        if found is None:
            return None
        query = PanelQuery.model_validate({**found.query.model_dump(), **panel.query})
        if not _holds_a_time_axis(query):
            return query
        window = build_opening_time_window(timesteps, panel.time_buckets)
        return query if window is None else query.model_copy(update={"time": window})

    def _get_preset_of(self, panel: StartingPanel) -> ViewPreset | None:
        """None for a panel that asks no query. Raises for a preset the framework does not
        declare, so a document names only presets that exist."""
        if panel.preset is None:
            return None
        found = self._presets.get(panel.preset)
        if found is None:
            raise UnknownStartingPresetError(panel.id, panel.preset)
        return found


def _holds_a_time_axis(query: PanelQuery) -> bool:
    return bool(query.group_by) and query.group_by[0] == TIME_KEY


NO_STARTING_VIEWS: Final = StartingViews(StartingViewDocument(views=()), ())
"""What a framework that ships no document answers."""
