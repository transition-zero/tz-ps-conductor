from __future__ import annotations

from enum import StrEnum


class AttributeKind(StrEnum):
    """How an expression reads an attribute.

    ``INPUT``: a number the modeller sets, which may multiply a variable in a constraint.
    ``VARIABLE``: a decision variable of the solve in a constraint, and the solved value
    after it, even where a component fixes it. ``RESULT``: only reported by the solve, so a
    constraint refuses it.
    """

    INPUT = "input"
    VARIABLE = "variable"
    RESULT = "result"
