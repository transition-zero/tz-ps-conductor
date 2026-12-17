from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from tz_ps_datawarehouse.config import DEFAULT_MAX_DIMENSION_LABELS
from tz_ps_models import NetworkDimension
from tz_ps_models.dimensions import DimensionProblem

from tz_ps_conductor.errors import TooManyLabelsError


@dataclass(frozen=True)
class DimensionLimits:
    max_labels: int = DEFAULT_MAX_DIMENSION_LABELS

    def validate_label_counts(self, dimensions: Iterable[NetworkDimension]) -> None:
        """Raises TooManyLabelsError for a dimension with more labels than a save takes."""
        problems = self.list_label_count_problems(
            (dimension.name, len(dimension.labels)) for dimension in dimensions
        )
        if problems:
            raise TooManyLabelsError(problems)

    def list_label_count_problems(
        self, counts: Iterable[tuple[str, int]]
    ) -> list[DimensionProblem]:
        """``counts`` holds each dimension's name and how many labels it has."""
        return [
            DimensionProblem(
                f"{name}.labels",
                f"the dimension has {count} labels, and a save takes {self.max_labels} at most",
            )
            for name, count in counts
            if count > self.max_labels
        ]
