from __future__ import annotations

import functools
from pathlib import Path

from tz_ps_models import ViewContent
from tz_ps_models.starting_views import load_starting_views

from tz_ps_pypsa.presets import VIEW_PRESETS

_DOCUMENT_PATH = Path(__file__).parent / "starting_views.json"


@functools.cache
def read_starting_views() -> tuple[ViewContent, ...]:
    return load_starting_views(_DOCUMENT_PATH, VIEW_PRESETS)
