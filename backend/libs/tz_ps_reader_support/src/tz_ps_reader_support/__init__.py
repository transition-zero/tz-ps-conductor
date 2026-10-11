"""Opening a NetCDF file for any framework's reader, and naming why it failed."""

from __future__ import annotations

from tz_ps_reader_support._opening import (
    as_load_failure,
    is_remote,
    open_dataset,
    validate_path_is_openable,
)

__all__ = ["as_load_failure", "is_remote", "open_dataset", "validate_path_is_openable"]
