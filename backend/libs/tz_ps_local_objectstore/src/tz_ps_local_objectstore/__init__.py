"""Only the composition root may import this package; every consumer holds the port."""

from __future__ import annotations

from tz_ps_local_objectstore.local_object_store import LocalObjectStore

__all__ = ["LocalObjectStore"]
