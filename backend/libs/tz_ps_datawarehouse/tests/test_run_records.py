from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

from tz_ps_datawarehouse.adapters.outbound._run_records import build_log_line
from tz_ps_models import LogSource


def test_a_log_line_stored_with_the_source_composer_reads_back_as_conductor() -> None:
    # Arrange
    row = SimpleNamespace(seq=1, at="2026-10-09T12:00:00+00:00", source="composer", text="a")

    # Act
    line = build_log_line(cast(Any, row))

    # Assert
    assert line.source is LogSource.CONDUCTOR
