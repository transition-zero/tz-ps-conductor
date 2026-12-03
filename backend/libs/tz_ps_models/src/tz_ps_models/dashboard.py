"""A network's dashboards: each an ordered list of cards on a grid twelve columns wide.

A card's shape is checked and its meaning is not: a formula that does not parse, a run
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

MAXIMUM_CARDS = 40

CardColumns = Literal[3, 4, 6, 8, 9, 12]
"""Twelfths of the grid's width."""

CardRows = Annotated[int, Field(ge=1, le=24)]
CardId = Annotated[StorableText, Field(min_length=1)]


def _normalise_name(name: str) -> str:
    return validate_storable_text(name.strip())


DashboardName = Annotated[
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


class CardFilterOperator(StrEnum):
    IN = "in"
    NOT_IN = "not in"
    GREATER = ">"
    GREATER_EQUAL = ">="
    LESS = "<"
    LESS_EQUAL = "<="
    EQUAL = "="
    NOT_EQUAL = "!="


class CardFilterCondition(_Stored):
    key: Annotated[StorableText, Field(min_length=1)]
    operator: CardFilterOperator
    values: tuple[StorableText | None, ...]


class CardFilter(_Stored):
    component_type: Annotated[StorableText, Field(min_length=1)]
    match: FilterMatch = FilterMatch.ALL
    conditions: tuple[CardFilterCondition, ...] = ()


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
    cols: CardColumns
    rows: CardRows


class ChartCardContent(_Placed):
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
    filter: CardFilter | None


class TableSort(_Stored):
    column: Annotated[int, Field(ge=0)] | None
    """The index of a column in the table's columns, or None for the rows' names."""
    descending: bool


class TableRowCondition(_Stored):
    column: Annotated[StorableText, Field(min_length=1)]
    """The ``id`` of one of the table's columns; one the table no longer has is kept."""
    operator: CardFilterOperator
    values: tuple[StorableText | None, ...]


class TableCardContent(_Placed):
    kind: Literal["table"]
    title: Annotated[StorableText, Field(max_length=80)] | None
    """None where the client shows a title of its own making."""
    component_type: StorableText
    group_by: StorableText
    columns: Annotated[tuple[Formula, ...], Field(min_length=1, max_length=MAXIMUM_EXPRESSIONS)]
    sort: TableSort | None
    total: bool
    filter: CardFilter | None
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
    filter: CardFilter | None


MetricSource = Annotated[RunFactSource | FormulaSource, Field(discriminator="kind")]


class MetricCardContent(_Placed):
    kind: Literal["metric"]
    label: StorableText
    source: MetricSource
    trend: bool


class TextCardContent(_Placed):
    kind: Literal["text"]
    heading: Annotated[StorableText, Field(max_length=80)]
    note: Annotated[StorableText, Field(max_length=280)]


class ChartCard(ChartCardContent):
    id: CardId


class TableCard(TableCardContent):
    id: CardId


class MetricCard(MetricCardContent):
    id: CardId


class TextCard(TextCardContent):
    id: CardId


CardContent = Annotated[
    ChartCardContent | TableCardContent | MetricCardContent | TextCardContent,
    Field(discriminator="kind"),
]
Card = Annotated[ChartCard | TableCard | MetricCard | TextCard, Field(discriminator="kind")]

_CARDS_BY_KIND: dict[str, type[ChartCard | TableCard | MetricCard | TextCard]] = {
    "chart": ChartCard,
    "table": TableCard,
    "metric": MetricCard,
    "text": TextCard,
}


def build_card(card_id: str, content: CardContent) -> Card:
    return _CARDS_BY_KIND[content.kind].model_validate({**content.model_dump(), "id": card_id})


def build_run_fact_card(card_id: str, label: str, name: str) -> MetricCard:
    """A quarter of the width and two rows, the size a single number takes."""
    return MetricCard(
        id=card_id,
        kind="metric",
        cols=3,
        rows=2,
        label=label,
        source=RunFactSource(kind="run_fact", name=name),
        trend=False,
    )


OBJECTIVE_CARD = build_run_fact_card("objective", "Objective", OBJECTIVE_FACT)

RUN_FACT_CARDS: tuple[Card, ...] = (
    OBJECTIVE_CARD,
    build_run_fact_card("solve-time", "Solve time", SOLVE_SECONDS_FACT),
)


class CardPreset(_Stored):
    id: StorableText
    title: StorableText
    card: CardContent


class DashboardContent(_Stored):
    name: DashboardName
    cards: Annotated[tuple[Card, ...], Field(max_length=MAXIMUM_CARDS)]
    needs_results: bool = False
    """True where the dashboard shows a solve's results, so a client hides it on a version
    with none. An update reads ``model_fields_set``: left out, the stored value stays."""

    @model_validator(mode="after")
    def _validate_distinct_card_ids(self) -> DashboardContent:
        counts = Counter(card.id for card in self.cards)
        repeated = sorted(card_id for card_id, count in counts.items() if count > 1)
        if repeated:
            raise ValueError(f"card ids are not unique: {repeated}")
        return self


class DefaultDashboard(DashboardContent):
    """A dashboard a framework's network starts with, and goes back to on a restore."""

    id: Annotated[StorableText, Field(min_length=1)]


def build_default_dashboards(
    overview: tuple[Card, ...], results: tuple[Card, ...]
) -> tuple[DefaultDashboard, ...]:
    return (
        DefaultDashboard(id="default", name="Overview", cards=overview),
        DefaultDashboard(id="results", name="Results", cards=results, needs_results=True),
    )


class Dashboard(DashboardContent):
    id: Annotated[StorableText, Field(min_length=1)]
    needs_results: bool
    is_default: bool
    """True while the cards are the framework's default, unedited."""
    revision: Annotated[StorableText, Field(min_length=1)]
    """Moves whenever the name, the cards, ``needs_results`` or ``is_default`` do. A
    warehouse assigns it."""
