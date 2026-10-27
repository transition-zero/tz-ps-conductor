from __future__ import annotations


class ConstraintError(ValueError): ...


class ConstraintSyntaxError(ConstraintError):
    """``position`` is the 0-based offset of the character at fault in the expression text,
    counted in Python characters (code points)."""

    def __init__(self, message: str, position: int) -> None:
        super().__init__(f"{message} (at position {position})")
        self.message = message
        self.position = position
