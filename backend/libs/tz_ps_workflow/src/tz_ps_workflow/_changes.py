from __future__ import annotations

from dataclasses import dataclass
from typing import ClassVar


@dataclass(frozen=True)
class AttributeChange:
    """What ``tz_ps_workflow.steps.change`` does to one static value. ``value`` is a plain
    value that is not a collection, or a reference that the run reads."""

    value: object

    # What a plain value or a reference in ``value`` must be; object takes any plain value.
    operand_type: ClassVar[object] = object
