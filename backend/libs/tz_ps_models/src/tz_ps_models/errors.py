"""The base every tz_ps_models error subclasses, so callers catching ValueError keep working."""

from __future__ import annotations


class ModelsError(ValueError): ...
