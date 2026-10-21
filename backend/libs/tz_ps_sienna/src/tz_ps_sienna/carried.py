"""Carried data: every part of a document Composer does not model, kept as attachments."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final

from tz_ps_models import NetworkModel

from tz_ps_sienna.component_types import URL_TOKENS

CARRIED_JSON: Final = "sienna/carried.json"
CARRIED_H5: Final = "sienna/carried.h5"


def build_carried(document: Mapping[str, Any]) -> dict[str, Any]:
    """The document with the components of every modelled type left out."""
    return {
        **document,
        "components": {
            component_type: records
            for component_type, records in document.get("components", {}).items()
            if component_type not in URL_TOKENS
        },
    }


def encode_carried(carried: Mapping[str, Any]) -> bytes:
    return json.dumps(carried, sort_keys=True, separators=(",", ":")).encode("utf-8")


def read_carried(model: NetworkModel) -> dict[str, Any]:
    held = model.attachments.get(CARRIED_JSON)
    if held is None:
        return {}
    loaded: dict[str, Any] = json.loads(held)
    return loaded
