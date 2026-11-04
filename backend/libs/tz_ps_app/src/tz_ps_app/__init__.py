from __future__ import annotations

import logging

from tz_ps_app.app import build_app

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["build_app"]
