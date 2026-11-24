from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tz_ps_testing.solver_harness import Report, ReportedOutput

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import SeriesKey


def build_report(outputs: Mapping[SeriesKey, Sequence[float]]) -> Report:
    return Report(
        outputs=[
            ReportedOutput(
                component_type=component_type,
                component=component,
                attribute=attribute,
                values=list(values),
            )
            for (component_type, component, attribute), values in outputs.items()
        ]
    )
