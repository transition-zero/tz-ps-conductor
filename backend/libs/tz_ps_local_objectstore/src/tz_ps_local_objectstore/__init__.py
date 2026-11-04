"""Only the composition root may import this package; every consumer holds the port."""

from __future__ import annotations

import logging

from tz_ps_local_objectstore.local_object_store import LocalObjectStore

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = ["LocalObjectStore"]
