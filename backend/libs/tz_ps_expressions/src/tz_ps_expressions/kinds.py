from __future__ import annotations

from enum import StrEnum


class AttributeKind(StrEnum):
    """How an expression reads an attribute.

    ``INPUT``: a value known before the solve, a number or text such as ``carrier``, and a
    number may multiply a variable in a constraint. ``VARIABLE``: a decision variable, or a
    value the solve sets as a linear function of one, and in a constraint stands for it;
    after the solve it is the solved value, even where a component fixes it. ``RESULT``:
    only reported by the solve, so a constraint refuses it.
    """

    INPUT = "input"
    VARIABLE = "variable"
    RESULT = "result"
