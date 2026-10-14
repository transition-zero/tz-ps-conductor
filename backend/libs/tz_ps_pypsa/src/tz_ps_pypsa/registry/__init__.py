"""The component registry: vocabulary, parsing, and the shipped artefact.

The registry artefact (``pypsa.gen.json``) is a verbatim, content-hashed
snapshot of the upstream framework's component definitions. This package
owns its *interpretation*: the type/status vocabulary, row parsing and
default-value semantics shared by every consumer — the codegen projections
under ``ci_scripts/`` and, in time, runtime validation in the warehouse.
"""

import json
from functools import cache, lru_cache
from pathlib import Path
from typing import Any

import pandas as pd

from tz_ps_pypsa.registry.default_fields import DEFAULT_INPUTS, DEFAULT_OUTPUTS
from tz_ps_pypsa.registry.vocabulary import (
    NON_FINITE,
    SERIES_CAPABLE_TYPES,
    UNSET,
    Attribute,
    FieldType,
    Status,
    find_default_rank,
    parse_attributes,
    parse_curve_capacities,
    parse_curve_fields,
    parse_default,
    parse_one_sign_curves,
)

_ARTEFACT_PATH = Path(__file__).parent / "pypsa.gen.json"


@lru_cache(maxsize=1)
def _load_artefact() -> dict[str, Any]:
    with _ARTEFACT_PATH.open(encoding="utf-8") as stream:
        loaded: dict[str, Any] = json.load(stream)
    return loaded


def load_registry_document() -> dict[str, Any]:
    """The artefact as stored, for a consumer that reads it whole rather than asking
    the registry a question.

    The cached document itself, not a copy: it is 155 KB and every caller so far only
    reads it. Treat it as read-only, as ``build_standard_type_table``'s frame already is.
    """
    return _load_artefact()


@cache
def build_standard_type_table(component_type: str) -> pd.DataFrame:
    """The catalogue of types the framework ships for ``component_type``, by name.

    An import compares a file's own type rows against this to tell a standard row from
    one somebody added, keeping only what differs. Read from the vendored artefact so
    the comparison needs no running framework, and so it is pinned to the version the
    rest of the registry describes rather than to whatever happens to be installed.

    Empty for a component type that has no catalogue, which is all but two of them.
    """
    entry = _load_artefact()["components"].get(component_type)
    rows = _load_artefact()["standard_types"].get(entry["list_name"]) if entry else None
    if not rows:
        return pd.DataFrame()
    table = pd.DataFrame(rows).set_index("name")
    # The artefact stores the upstream CSV verbatim, so a blank cell is a blank string
    # and every value is text. Both are interpreted here, as an attribute's default is:
    # the framework fills a blank with the attribute's declared default when it reads
    # the same file, so a caller comparing against the raw text would read a pristine
    # row as edited, and one comparing "0.642" against 0.642 would read every row so.
    declared = _read_declared_defaults(component_type)
    for column in table.columns:
        filled = table[column].replace("", declared.get(column, ""))
        numeric = pd.to_numeric(filled, errors="coerce")
        table[column] = numeric if numeric.notna().all() else filled
    return table


def _read_declared_defaults(component_type: str) -> dict[str, str]:
    """Each attribute's declared default for a component type, as written upstream."""
    entry = _load_artefact()["components"].get(component_type) or {}
    return {row["attribute"]: row["default"] for row in entry.get("attributes", [])}


@lru_cache(maxsize=1)
def read_registry_version() -> str:
    """The upstream version the shipped artefact was generated from, e.g. ``1.3.0``.

    Read from the artefact rather than recorded a second time in Python, so there is
    nothing to keep in step with it. Read lazily and cached, so a normal import never
    opens the file.
    """
    return str(_load_artefact()["source"]["pypsa_version"])


__all__ = [
    "DEFAULT_INPUTS",
    "DEFAULT_OUTPUTS",
    "NON_FINITE",
    "SERIES_CAPABLE_TYPES",
    "UNSET",
    "Attribute",
    "FieldType",
    "Status",
    "find_default_rank",
    "parse_default",
    "parse_curve_fields",
    "parse_curve_capacities",
    "parse_one_sign_curves",
    "parse_attributes",
    "load_registry_document",
    "read_registry_version",
    "build_standard_type_table",
]
