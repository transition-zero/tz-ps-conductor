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
        problems = [
            DimensionProblem(
                f"{dimension.name}.labels",
                f"the dimension has {len(dimension.labels)} labels, and a save takes "
                f"{self.max_labels} at most",
            )
            for dimension in dimensions
            if len(dimension.labels) > self.max_labels
        ]
        if problems:
            raise TooManyLabelsError(problems)
