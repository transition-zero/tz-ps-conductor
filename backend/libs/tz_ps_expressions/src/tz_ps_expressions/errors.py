from __future__ import annotations


class ConstraintError(ValueError): ...


class ConstraintSyntaxError(ConstraintError):
    """``position`` is the 0-based offset of the character at fault in the expression text,
    counted in Python characters (code points). ``end``, counted the same way, is just past
    what starts there: a token, or the call, reference, filter or condition the refusal
    names. A refusal anchored on an operator marks the operator alone."""

    def __init__(self, message: str, position: int, end: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position
        self.end = end


class ConstraintCheckError(ConstraintError):
    """A constraint that parses but that its kinds or shapes refuse. ``position`` and
    ``end`` count code points, as ``ConstraintSyntaxError``'s do."""

    def __init__(self, message: str, position: int, end: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position
        self.end = end


class DivisionByZeroError(ConstraintError):
    """A division whose divisor is zero in a cell that holds a value. ``position`` and
    ``end`` mark the operator, counted as ``ConstraintSyntaxError``'s are."""

    def __init__(self, position: int, end: int) -> None:
        super().__init__(f"This divides by zero. (at position {position})")
        self.message = "This divides by zero."
        self.position = position
        self.end = end
