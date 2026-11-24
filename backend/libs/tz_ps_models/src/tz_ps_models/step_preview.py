from __future__ import annotations

from typing import Final

from pydantic import BaseModel, ConfigDict, JsonValue, model_validator

from tz_ps_models.errors import MalformedPreviewError
from tz_ps_models.types import StorableText

PREVIEW_ROW_LIMIT: Final = 10
"""The meeting of 2026-10-14 set it: a step keeps its first 10 rows as a preview."""


class PreviewTable(BaseModel):
    """One table of a step's preview: a component type of a ``Network``, one series
    attribute of one component type, or a report."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: StorableText
    """``Generator``, or ``Generator.p_max_pu`` for a series."""

    columns: tuple[StorableText, ...]
    rows: tuple[tuple[JsonValue, ...], ...]
    row_count: int
    """The rows of the whole table, which ``rows`` holds the first few of."""

    @model_validator(mode="after")
    def _validate_each_row_fills_every_column(self) -> PreviewTable:
        for row in self.rows:
            if len(row) != len(self.columns):
                raise MalformedPreviewError(
                    f"the table {self.name!r} has {len(self.columns)} columns and a row of "
                    f"{len(row)} cells"
                )
        return self

    @model_validator(mode="after")
    def _validate_the_count_covers_the_rows(self) -> PreviewTable:
        if len(self.rows) > min(self.row_count, PREVIEW_ROW_LIMIT):
            raise MalformedPreviewError(
                f"the table {self.name!r} holds {len(self.rows)} of {self.row_count} rows, and a "
                f"preview holds {PREVIEW_ROW_LIMIT} rows or fewer"
            )
        return self


class StepPreview(BaseModel):
    """The first rows of one step's output. A number that JSON cannot hold is spelled as
    ``NON_FINITE_BY_SPELLING`` spells it, so a preview carries NaN and infinity."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    step_key: StorableText
    value: JsonValue
    """The output's plain values: a plain output whole, or one entry for each plain field
    of a model. A ``Network`` is in ``tables`` instead, and is not here."""

    is_cut: bool
    """True when ``value`` holds fewer items than the output did."""

    tables: tuple[PreviewTable, ...]
