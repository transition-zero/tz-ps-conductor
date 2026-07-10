"""The component registry: vocabulary, parsing, and the shipped artefact.

The registry artefact (``pypsa.gen.json``) is a verbatim, content-hashed
snapshot of the upstream framework's component definitions. This package
owns its *interpretation*: the type/status vocabulary, row parsing and
default-value semantics shared by every consumer — the codegen projections
under ``ci_scripts/`` and, in time, runtime validation in the warehouse.
"""

from tz_ps_composer.registry.vocabulary import (
    UNSET,
    Attribute,
    FieldType,
    Status,
    interpret_default,
    parse_attributes,
)

__all__ = [
    "UNSET",
    "Attribute",
    "FieldType",
    "Status",
    "interpret_default",
    "parse_attributes",
]
