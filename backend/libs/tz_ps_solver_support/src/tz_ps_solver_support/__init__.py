"""Reading a solve's input handover and writing its output handover, for any framework's
solver."""

from __future__ import annotations

import logging

from tz_ps_solver_support._duckdb import open_connection
from tz_ps_solver_support._input_document import InputDocument, read_input_document
from tz_ps_solver_support._measure_windows import (
    RUN_VALUE_ROW_BYTES,
    HandoverSeries,
    HeldSeries,
    WindowSeries,
    calculate_measure_windows,
)
from tz_ps_solver_support._output_document import (
    SolvedFrame,
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
)
from tz_ps_solver_support._output_handover import write_output_handover, write_run_values
from tz_ps_solver_support._run_value_parts import RunValueParts, open_run_value_parts
from tz_ps_solver_support._wide_frames import (
    EVERY_FRAME,
    FrameSelection,
    RaggedSeriesError,
    WideFrame,
    read_wide_frames,
)

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "EVERY_FRAME",
    "RUN_VALUE_ROW_BYTES",
    "FrameSelection",
    "HandoverSeries",
    "HeldSeries",
    "InputDocument",
    "RaggedSeriesError",
    "RunValueParts",
    "SolvedFrame",
    "SolvedNetwork",
    "SolvedParameter",
    "WideFrame",
    "WindowSeries",
    "build_output_document",
    "calculate_measure_windows",
    "open_connection",
    "open_run_value_parts",
    "read_input_document",
    "read_wide_frames",
    "write_output_handover",
    "write_run_values",
]
