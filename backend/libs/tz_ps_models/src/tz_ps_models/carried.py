from __future__ import annotations

from pydantic import BaseModel, ConfigDict

from tz_ps_models.component import ComponentKey


class CarriedItem(BaseModel):
    """One item of a network file the framework keeps without modelling it, such as a
    component of a type it does not describe or a row of an association table."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    item_type: str
    source_id: int | None
    """The id the file gives it, or None for an item the file gives none."""
    references: tuple[ComponentKey, ...] = ()
    """The components of the network it references."""
