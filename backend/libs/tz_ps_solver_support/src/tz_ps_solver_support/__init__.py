"""Reading a solve's input handover and writing its output handover, for any framework's
solver."""

from __future__ import annotations

import logging

from tz_ps_solver_support._duckdb import open_connection
from tz_ps_solver_support._input_document import InputDocument, read_input_document
from tz_ps_solver_support._measure_windows import (
    HeldSeries,
    TimestepFootprint,
    WindowSeries,
    build_measure_windows,
    open_handover_series,
)
from tz_ps_solver_support._output_document import (
    SolvedFrame,
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
)
from tz_ps_solver_support._output_handover import (
    write_output_handover,
    write_output_handover_through,
    write_run_values,
    write_solved_series_through,
)
from tz_ps_solver_support._run_value_parts import RunValueParts, open_run_value_parts
from tz_ps_solver_support._wide_frames import RaggedSeriesError, WideFrame, read_wide_frames

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "HeldSeries",
    "InputDocument",
    "RaggedSeriesError",
    "RunValueParts",
    "SolvedFrame",
    "SolvedNetwork",
    "SolvedParameter",
    "TimestepFootprint",
    "WideFrame",
    "WindowSeries",
    "build_measure_windows",
    "build_output_document",
    "open_connection",
    "open_run_value_parts",
    "open_handover_series",
    "read_input_document",
    "read_wide_frames",
    "write_output_handover",
    "write_output_handover_through",
    "write_run_values",
    "write_solved_series_through",
]
