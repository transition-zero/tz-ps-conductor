from __future__ import annotations


class ConstraintError(ValueError): ...


class ConstraintSyntaxError(ConstraintError):
    """``position`` is the 0-based offset of the character at fault in the expression text,
    counted in Python characters (code points)."""

    def __init__(self, message: str, position: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position


class ConstraintCheckError(ConstraintError):
    """A constraint that parses but that its kinds or shapes refuse. ``position`` counts
    code points, as ``ConstraintSyntaxError``'s does."""

    def __init__(self, message: str, position: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position


class DivisionByZeroError(ConstraintError):
    """A division whose divisor is zero in a cell that holds a value. ``position`` is where
    the operator stands, counted as ``ConstraintSyntaxError``'s is."""

    def __init__(self, position: int) -> None:
        super().__init__(f"This divides by zero. (at position {position})")
        self.message = "This divides by zero."
        self.position = position
