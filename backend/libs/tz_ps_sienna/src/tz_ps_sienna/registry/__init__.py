import json
from functools import cache
from pathlib import Path
from typing import Any

_ARTEFACT_PATH = Path(__file__).parent / "sienna.gen.json"


@cache
def load_registry() -> dict[str, Any]:
    with _ARTEFACT_PATH.open(encoding="utf-8") as stream:
        loaded: dict[str, Any] = json.load(stream)
    return loaded


def read_registry_version() -> str:
    return str(load_registry()["source"]["sienna_schema_version"])


def list_modelled_types() -> dict[str, Any]:
    modelled: dict[str, Any] = load_registry()["modelled_types"]
    return modelled
