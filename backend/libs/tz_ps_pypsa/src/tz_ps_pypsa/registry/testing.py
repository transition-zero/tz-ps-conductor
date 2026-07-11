"""Shared test support for the registry: a factory for raw registry attribute
rows. It lives in the (workspace-internal) library so the tz_ps_pypsa member
suite and the composer app suite import one definition, rather than keeping
byte-for-byte copies in two conftests that could drift as the row shape changes.
"""

from __future__ import annotations


def make_registry_row(**overrides: str) -> dict[str, str]:
    """A raw registry attribute row with sensible, overridable defaults."""
    row = {
        "attribute": "p_nom",
        "type": "float",
        "unit": "MW",
        "default": "0",
        "description": "Nominal power.",
        "status": "Input (optional)",
    }
    row.update(overrides)
    return row
