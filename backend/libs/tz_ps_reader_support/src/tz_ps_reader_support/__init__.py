"""Opening a NetCDF file for any framework's reader, and naming why it failed."""

from __future__ import annotations

import logging

from tz_ps_reader_support._opening import (
    as_load_failure,
    open_dataset,
    validate_path_is_openable,
)

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["as_load_failure", "open_dataset", "validate_path_is_openable"]
