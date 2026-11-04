"""Reading a Calliope model file into the ReadModel tz_ps_calliope imports."""

from __future__ import annotations

import logging

from tz_ps_reader_calliope.loader import load_calliope_model

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["load_calliope_model"]
