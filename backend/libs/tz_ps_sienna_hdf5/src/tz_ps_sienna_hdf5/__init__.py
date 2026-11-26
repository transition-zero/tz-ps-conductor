"""Sienna's HDF5 series file layout, shared by the writer and the solver."""

from __future__ import annotations

import logging

from tz_ps_sienna_hdf5.series_file import (
    ROOT_ATTRIBUTES,
    SINGLE,
    TIMESTAMPS,
    find_missing_arrays,
    write_series_file,
)

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["ROOT_ATTRIBUTES", "SINGLE", "TIMESTAMPS", "find_missing_arrays", "write_series_file"]
