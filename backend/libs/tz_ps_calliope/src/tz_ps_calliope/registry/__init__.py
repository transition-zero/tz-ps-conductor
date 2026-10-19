import json
from functools import cache
from pathlib import Path

from tz_ps_calliope.registry.vocabulary import (
    Dtype,
    Entry,
    EntryKind,
    MathFile,
    Registry,
    RegistryParseError,
    parse_registry,
)

_ARTEFACT_PATH = Path(__file__).parent / "calliope.gen.json"


@cache
def load_registry() -> Registry:
    with _ARTEFACT_PATH.open(encoding="utf-8") as stream:
        return parse_registry(json.load(stream))


def read_registry_version() -> str:
    return load_registry().version


__all__ = [
    "Dtype",
    "Entry",
    "EntryKind",
    "MathFile",
    "Registry",
    "RegistryParseError",
    "load_registry",
    "parse_registry",
    "read_registry_version",
]
