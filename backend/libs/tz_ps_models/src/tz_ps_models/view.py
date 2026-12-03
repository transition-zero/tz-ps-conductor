"""A network's views: each an ordered list of panels on a grid twelve columns wide.

A panel's shape is checked and its meaning is not: a formula that does not parse, a run
fact no run lists and a component type the network lacks are all kept as sent.
"""

from __future__ import annotations

from collections import Counter
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from tz_ps_models.grouped_values import MAXIMUM_EXPRESSIONS, Aggregate, FilterMatch
from tz_ps_models.run_facts import OBJECTIVE_FACT, SOLVE_SECONDS_FACT
from tz_ps_models.types import StorableText, validate_storable_text

MAXIMUM_PANELS = 40

PanelColumns = Literal[3, 4, 6, 8, 9, 12]
"""Twelfths of the grid's width."""

PanelRows = Annotated[int, Field(ge=1, le=24)]
PanelId = Annotated[StorableText, Field(min_length=1)]


def _normalise_name(name: str) -> str:
    return validate_storable_text(name.strip())


ViewName = Annotated[
    str,
    # Measured as sent, so a published schema can say the same; the pattern leaves at
    # least one character once the white space at the ends is gone.
    StringConstraints(min_length=1, max_length=60, pattern=r"\S"),
    AfterValidator(_normalise_name),
]


class _Stored(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class Formula(_Stored):
    id: StorableText
    """Which entry of a value list it is: two entries can share an expression."""
    name: StorableText
    expression: StorableText
    unit: StorableText | None


class PanelFilterOperator(StrEnum):
    IN = "in"
    NOT_IN = "not in"
    GREATER = ">"
    GREATER_EQUAL = ">="
    LESS = "<"
    LESS_EQUAL = "<="
    EQUAL = "="
    NOT_EQUAL = "!="


class PanelFilterCondition(_Stored):
    key: Annotated[StorableText, Field(min_length=1)]
    operator: PanelFilterOperator
    values: tuple[StorableText | None, ...]


class PanelFilter(_Stored):
    component_type: Annotated[StorableText, Field(min_length=1)]
    match: FilterMatch = FilterMatch.ALL
    conditions: tuple[PanelFilterCondition, ...] = ()


class ChartAggregate(StrEnum):
    SUM = "sum"
    MEAN = "mean"
    MAX = "max"
    MIN = "min"


class ChartResolution(StrEnum):
    AS_MODELLED = "as-modelled"
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"


class ChartType(StrEnum):
    COLUMN = "column"
    STACKED_COLUMN = "stacked-column"
    BAR = "bar"
    LINE = "line"
    AREA = "area"
    STACKED_AREA = "stacked-area"
    STACKED_LINE = "stacked-line"
    PIE = "pie"


class ChartXLimit(StrEnum):
    LARGEST = "largest"
    ALL = "all"


class _Placed(_Stored):
    cols: PanelColumns
    rows: PanelRows


class ChartPanelContent(_Placed):
    kind: Literal["chart"]
    preset: StorableText | None
    result: bool
    component_type: StorableText
    value: Formula | None
    x: StorableText
    colour: StorableText | None
    facet: StorableText | None
    aggregate: ChartAggregate
    resolution: ChartResolution
    type: ChartType
    x_limit: ChartXLimit
    filter: PanelFilter | None


class TableSort(_Stored):
    column: Annotated[int, Field(ge=0)] | None
    """The index of a column in the table's columns, or None for the rows' names."""
    descending: bool


class TableRowCondition(_Stored):
    column: Annotated[StorableText, Field(min_length=1)]
    """The ``id`` of one of the table's columns; one the table no longer has is kept."""
    operator: PanelFilterOperator
    values: tuple[StorableText | None, ...]


class TablePanelContent(_Placed):
    kind: Literal["table"]
    title: Annotated[StorableText, Field(max_length=80)] | None
    """None where the client shows a title of its own making."""
    component_type: StorableText
    group_by: StorableText
    columns: Annotated[tuple[Formula, ...], Field(min_length=1, max_length=MAXIMUM_EXPRESSIONS)]
    sort: TableSort | None
    total: bool
    filter: PanelFilter | None
    row_filter: tuple[TableRowCondition, ...] = ()
    """Applied by the client to the worked-out values; the server stores it unread."""


class RunFactSource(_Stored):
    kind: Literal["run_fact"]
    name: Annotated[StorableText, Field(min_length=1)]


class FormulaSource(_Stored):
    kind: Literal["formula"]
    component_type: StorableText | None
    value: Formula
    aggregate: Aggregate
    filter: PanelFilter | None


MetricSource = Annotated[RunFactSource | FormulaSource, Field(discriminator="kind")]


class MetricPanelContent(_Placed):
    kind: Literal["metric"]
    label: StorableText
    source: MetricSource
    trend: bool


class TextPanelContent(_Placed):
    kind: Literal["text"]
    heading: Annotated[StorableText, Field(max_length=80)]
    note: Annotated[StorableText, Field(max_length=280)]


class ChartPanel(ChartPanelContent):
    id: PanelId


class TablePanel(TablePanelContent):
    id: PanelId


class MetricPanel(MetricPanelContent):
    id: PanelId


class TextPanel(TextPanelContent):
    id: PanelId


PanelContent = Annotated[
    ChartPanelContent | TablePanelContent | MetricPanelContent | TextPanelContent,
    Field(discriminator="kind"),
]
Panel = Annotated[ChartPanel | TablePanel | MetricPanel | TextPanel, Field(discriminator="kind")]

_PANELS_BY_KIND: dict[str, type[ChartPanel | TablePanel | MetricPanel | TextPanel]] = {
    "chart": ChartPanel,
    "table": TablePanel,
    "metric": MetricPanel,
    "text": TextPanel,
}


def build_panel(panel_id: str, content: PanelContent) -> Panel:
    return _PANELS_BY_KIND[content.kind].model_validate({**content.model_dump(), "id": panel_id})


def build_run_fact_panel(panel_id: str, label: str, name: str) -> MetricPanel:
    """A quarter of the width and two rows, the size a single number takes."""
    return MetricPanel(
        id=panel_id,
        kind="metric",
        cols=3,
        rows=2,
        label=label,
        source=RunFactSource(kind="run_fact", name=name),
        trend=False,
    )


OBJECTIVE_PANEL = build_run_fact_panel("objective", "Objective", OBJECTIVE_FACT)

RUN_FACT_PANELS: tuple[Panel, ...] = (
    OBJECTIVE_PANEL,
    build_run_fact_panel("solve-time", "Solve time", SOLVE_SECONDS_FACT),
)


class ViewPreset(_Stored):
    id: StorableText
    title: StorableText
    panel: PanelContent


class ViewContent(_Stored):
    name: ViewName
    panels: Annotated[tuple[Panel, ...], Field(max_length=MAXIMUM_PANELS)]
    needs_results: bool = False
    """True where the view shows a solve's results, so a client hides it on a version
    with none. An update reads ``model_fields_set``: left out, the stored value stays."""

    @model_validator(mode="after")
    def _validate_distinct_panel_ids(self) -> ViewContent:
        counts = Counter(panel.id for panel in self.panels)
        repeated = sorted(panel_id for panel_id, count in counts.items() if count > 1)
        if repeated:
            raise ValueError(f"panel ids are not unique: {repeated}")
        return self


class DefaultView(ViewContent):
    """A view a framework's network starts with, and goes back to on a restore."""

    id: Annotated[StorableText, Field(min_length=1)]


def build_default_views(
    overview: tuple[Panel, ...], results: tuple[Panel, ...]
) -> tuple[DefaultView, ...]:
    return (
        DefaultView(id="default", name="Overview", panels=overview),
        DefaultView(id="results", name="Results", panels=results, needs_results=True),
    )


class View(ViewContent):
    id: Annotated[StorableText, Field(min_length=1)]
    needs_results: bool
    is_default: bool
    """True while the panels are the framework's default, unedited."""
    revision: Annotated[StorableText, Field(min_length=1)]
    """Moves whenever the name, the panels, ``needs_results`` or ``is_default`` do. A
    warehouse assigns it."""
