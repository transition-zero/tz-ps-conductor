"""Writing a Sienna network as a system document and its HDF5 series file."""

from __future__ import annotations

import logging

from tz_ps_writer_sienna.writer import write_sienna_network

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["write_sienna_network"]
