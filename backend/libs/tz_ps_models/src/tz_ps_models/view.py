"""A network's views. A panel's ``query`` is checked for its types alone, so a formula that
does not parse is kept as sent; its ``display``, and the view's, the server stores whole and
never reads."""

from __future__ import annotations

from collections import Counter
from typing import Annotated

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    StringConstraints,
    model_validator,
)

from tz_ps_models.query_body import GroupLimitBody, QueryBody, TimeWindowBody
from tz_ps_models.types import StorableText, validate_storable_text

MAXIMUM_PANELS = 40

Display = dict[str, JsonValue]


def _normalise_name(name: str) -> str:
    return validate_storable_text(name.strip())


ViewName = Annotated[
    str,
    # Measured as sent, so a published schema can say the same; the pattern leaves at
    # least one character once the white space at the ends is gone.
    StringConstraints(min_length=1, max_length=60, pattern=r"\S"),
    AfterValidator(_normalise_name),
]


class PanelQuery(QueryBody):
    model_config = ConfigDict(frozen=True)

    component_type: Annotated[str, Field(min_length=1)] | None = None

    # Left out when empty, as a query of `expressions` holds none: sent back, "" is refused.
    expression: Annotated[str, Field(min_length=1, exclude_if=lambda held: held == "")] = ""

    time: TimeWindowBody | None = None
    limits: dict[str, GroupLimitBody] = {}
    split_by_sign: bool = False


class Panel(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: Annotated[StorableText, Field(min_length=1)]
    query: PanelQuery | None
    display: Display


class ViewPreset(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: StorableText
    title: StorableText
    query: PanelQuery


class ViewContent(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: ViewName
    display: Display
    panels: Annotated[tuple[Panel, ...], Field(max_length=MAXIMUM_PANELS)]

    @model_validator(mode="after")
    def _validate_storable_throughout(self) -> ViewContent:
        _validate_storable(self.model_dump(mode="json"))
        return self

    @model_validator(mode="after")
    def _validate_distinct_panel_ids(self) -> ViewContent:
        counts = Counter(panel.id for panel in self.panels)
        repeated = sorted(panel_id for panel_id, count in counts.items() if count > 1)
        if repeated:
            raise ValueError(f"panel ids are not unique: {repeated}")
        return self


def _validate_storable(held: JsonValue) -> None:
    if isinstance(held, str):
        validate_storable_text(held)
    elif isinstance(held, dict):
        for key, value in held.items():
            validate_storable_text(key)
            _validate_storable(value)
    elif isinstance(held, list):
        for value in held:
            _validate_storable(value)


class View(ViewContent):
    id: Annotated[StorableText, Field(min_length=1)]
    revision: Annotated[StorableText, Field(min_length=1)]
    """Moves whenever the name, the display or the panels do. A warehouse assigns it."""
