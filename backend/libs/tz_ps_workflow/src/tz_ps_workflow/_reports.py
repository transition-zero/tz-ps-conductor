from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict
from tz_ps_models import StepStatus

from tz_ps_workflow._branch_results import BranchOutcome, BranchResults
from tz_ps_workflow.errors import MissingReportValueError

if TYPE_CHECKING:
    import pandas as pd

# The columns that every report holds in front of the values it collected.
ROW_KEY_COLUMN = "row"
STATUS_COLUMN = "status"
REASON_COLUMN = "reason"
# A branch value and a collected value can share a name, and either can be called "row",
# "status" or "reason", so each source keeps a namespace of its own in the frame.
GIVEN_PREFIX = "given."
VALUE_PREFIX = "value."


class ReportRow(BaseModel):
    """One branch or one pass. ``values`` holds the values of the row that it collected, and
    is empty for a row that did not succeed."""

    model_config = ConfigDict(frozen=True)

    row_key: str
    status: str
    """The value of a ``StepStatus``; a step output holds no Enum of another package."""
    reason: str | None = None
    given: dict[str, bool | int | float | str | None] = {}
    values: dict[str, float] = {}

    @property
    def is_succeeded(self) -> bool:
        return self.status == StepStatus.SUCCEEDED.value


class Report(BaseModel):
    """A table for a person to read: one row for each branch of a branches step, or for each
    pass of a loop over a list. ``columns`` holds the values each row collected, in the order
    the first row that succeeded gave them."""

    model_config = ConfigDict(frozen=True)

    step_key: str
    columns: tuple[str, ...]
    rows: tuple[ReportRow, ...]

    def list_values(self, column: str) -> list[float | None]:
        """One value for each row, in order, and ``None`` for a row that has none."""
        self._validate_column(column)
        return [row.values.get(column) for row in self.rows]

    def get_values(self, column: str) -> list[float]:
        """Raises MissingReportValueError when a row has no value for the column, naming each
        such row, so a step that needs every value fails."""
        self._validate_column(column)
        missing = [row.row_key for row in self.rows if column not in row.values]
        if missing:
            raise MissingReportValueError(
                f"the report of {self.step_key!r} has no {column!r} for "
                f"{', '.join(repr(row_key) for row_key in missing)}"
            )
        return [row.values[column] for row in self.rows]

    def build_frame(self) -> pd.DataFrame:
        """For display alone: a report is the stored table, and a frame is a view of it."""
        import pandas as pd

        return pd.DataFrame([self._build_frame_row(row) for row in self.rows])

    def _validate_column(self, column: str) -> None:
        if column not in self.columns:
            named = ", ".join(repr(held) for held in self.columns) or "no column"
            raise MissingReportValueError(
                f"the report of {self.step_key!r} has no column {column!r}; it has {named}"
            )

    def _build_frame_row(self, row: ReportRow) -> dict[str, object]:
        """Every field of the row reaches the frame, because the frame is a view of the stored
        table. The three sources cannot overwrite each other, so a branch value named
        ``status`` and a collected value named ``status`` both show."""
        return {
            ROW_KEY_COLUMN: row.row_key,
            STATUS_COLUMN: row.status,
            REASON_COLUMN: row.reason,
            **{f"{GIVEN_PREFIX}{name}": value for name, value in row.given.items()},
            **{f"{VALUE_PREFIX}{column}": row.values.get(column) for column in self.columns},
        }


def build_report(step_key: str, results: BranchResults[dict[str, float]]) -> Report:
    """One row for each outcome, in the order of the outcomes. The columns are every name
    that a row that succeeded collected, in the order the rows gave them."""
    rows = [_build_row(outcome) for outcome in results.outcomes]
    return Report(step_key=step_key, columns=_list_columns(rows), rows=tuple(rows))


def _build_row(outcome: BranchOutcome[dict[str, float]]) -> ReportRow:
    return ReportRow(
        row_key=outcome.branch_key,
        status=outcome.status.value,
        reason=outcome.reason,
        given=dict(outcome.values),
        values=_read_values(outcome),
    )


def _read_values(outcome: BranchOutcome[dict[str, float]]) -> dict[str, float]:
    """A row that did not succeed has no values, whatever its last step gave."""
    if not outcome.is_succeeded or outcome.output is None:
        return {}
    return {name: float(value) for name, value in outcome.output.items()}


def _list_columns(rows: Sequence[ReportRow]) -> tuple[str, ...]:
    columns: dict[str, None] = {}
    for row in rows:
        columns.update(dict.fromkeys(row.values))
    return tuple(columns)
