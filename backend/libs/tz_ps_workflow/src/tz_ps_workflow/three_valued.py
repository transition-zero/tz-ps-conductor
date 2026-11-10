"""The values of a loop test that reads the pass before, as SQL's ``NULL`` is a value: a
generated module calls ``Not``, ``All`` and ``Any`` of this module in such a test."""

from __future__ import annotations

from typing import Final, final


@final
class NoValue:
    """What the pass before gives in pass 1. Arithmetic on it gives it, a comparison with it
    gives it, and it is false, so a test that gives it does not hold."""

    def __bool__(self) -> bool:
        return False

    def __repr__(self) -> str:
        return "NO_VALUE"

    def __eq__(self, other: object) -> NoValue:  # type: ignore[override]
        return self

    def __ne__(self, other: object) -> NoValue:  # type: ignore[override]
        return self

    def __lt__(self, other: object) -> NoValue:
        return self

    def __le__(self, other: object) -> NoValue:
        return self

    def __gt__(self, other: object) -> NoValue:
        return self

    def __ge__(self, other: object) -> NoValue:
        return self

    def __sub__(self, other: object) -> NoValue:
        return self

    def __rsub__(self, other: object) -> NoValue:
        return self

    def __truediv__(self, other: object) -> NoValue:
        return self

    def __rtruediv__(self, other: object) -> NoValue:
        return self

    def __abs__(self) -> NoValue:
        return self


NO_VALUE: Final = NoValue()


def Not(value: object) -> bool | NoValue:
    return NO_VALUE if value is NO_VALUE else not value


def All(*values: object) -> bool | NoValue:
    """False when one value is false, else no value when one is no value, else True."""
    if any(value is not NO_VALUE and not value for value in values):
        return False
    return NO_VALUE if _holds_no_value(values) else True


def Any(*values: object) -> bool | NoValue:
    """True when one value is true, else no value when one is no value, else False."""
    if any(value is not NO_VALUE and value for value in values):
        return True
    return NO_VALUE if _holds_no_value(values) else False


def _holds_no_value(values: tuple[object, ...]) -> bool:
    return any(value is NO_VALUE for value in values)
