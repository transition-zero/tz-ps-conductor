"""The Calliope registry artefact's vocabulary and its parser.

Every token is checked here: a Calliope bump that adds an entry kind or a lookup dtype
fails to load, naming the entry, rather than being read as one this code knows.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final

from tz_ps_models.values import MetadataValue

SCHEMA_VERSION: Final = 1

ENTRY_KEYS: Final = (
    "kind",
    "math_file",
    "title",
    "description",
    "unit",
    "default",
    "dtype",
    "one_of",
    "pivot_values_to_dim",
    "resample_method",
    "foreach",
    "series",
)


class EntryKind(StrEnum):
    PARAMETER = "parameter"
    LOOKUP = "lookup"
    VARIABLE = "variable"
    GLOBAL_EXPRESSION = "global_expression"
    POSTPROCESSED = "postprocessed"
    SETTING = "setting"


class Dtype(StrEnum):
    STRING = "string"
    BOOL = "bool"
    FLOAT = "float"
    INTEGER = "integer"
    DATETIME = "datetime"


class RegistryParseError(ValueError):
    pass


@dataclass(frozen=True)
class Entry:
    """One parameter, lookup, output or setting.

    ``default`` holds a non-finite number as its sentinel string (``"Infinity"``,
    ``"NaN"``), as a stored value does. ``math_file`` is None for a setting, which no
    maths file declares.
    """

    name: str
    kind: EntryKind
    math_file: str | None
    title: str | None
    description: str | None
    unit: str | None
    default: MetadataValue | None
    resample_method: str | None
    dtype: Dtype | None
    one_of: tuple[str, ...]
    pivot_values_to_dim: str | None
    foreach: tuple[str, ...]
    series: bool


@dataclass(frozen=True)
class MathFile:
    name: str
    sha256: str
    dimensions: tuple[str, ...]


@dataclass(frozen=True)
class Registry:
    version: str
    math_files: Mapping[str, MathFile]
    entries: Mapping[str, Entry]


def _parse_token[T: StrEnum](enum: type[T], name: str, field: str, token: Any) -> T:
    try:
        return enum(token)
    except ValueError:
        raise RegistryParseError(f"entry {name!r} has an unknown {field} {token!r}") from None


def _parse_entry(name: str, row: Mapping[str, Any]) -> Entry:
    missing = [key for key in ENTRY_KEYS if key not in row]
    if missing:
        raise RegistryParseError(f"entry {name!r} has no {missing[0]!r}")
    series = row["series"]
    if not isinstance(series, bool):
        raise RegistryParseError(f"entry {name!r} has a series {series!r} that is not a boolean")
    dtype = row["dtype"]
    return Entry(
        name=name,
        kind=_parse_token(EntryKind, name, "kind", row["kind"]),
        math_file=row["math_file"],
        title=row["title"],
        description=row["description"],
        unit=row["unit"],
        default=row["default"],
        resample_method=row["resample_method"],
        dtype=None if dtype is None else _parse_token(Dtype, name, "dtype", dtype),
        one_of=tuple(row["one_of"]),
        pivot_values_to_dim=row["pivot_values_to_dim"],
        foreach=tuple(row["foreach"]),
        series=series,
    )


def parse_registry(document: Mapping[str, Any]) -> Registry:
    if document.get("schema_version") != SCHEMA_VERSION:
        raise RegistryParseError(
            f"schema_version {document.get('schema_version')!r} is not {SCHEMA_VERSION}"
        )
    math_files = {
        name: MathFile(name, row["sha256"], tuple(row["dimensions"]))
        for name, row in document["math_files"].items()
    }
    entries = {name: _parse_entry(name, row) for name, row in document["entries"].items()}
    return Registry(document["source"]["calliope_version"], math_files, entries)
