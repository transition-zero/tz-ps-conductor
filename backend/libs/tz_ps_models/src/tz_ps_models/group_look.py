from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class GroupLook:
    """Where each value of a group key, the name of a component of ``component_type``, has
    the colour and the label a chart draws it with. Both attributes hold text."""

    component_type: str
    color_attribute: str
    label_attribute: str
