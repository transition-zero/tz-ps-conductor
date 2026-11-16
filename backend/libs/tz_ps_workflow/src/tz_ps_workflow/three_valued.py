"""The values of a loop test that reads the pass before, as SQL's ``NULL`` is a value: a
generated module calls ``Not``, ``All`` and ``Any`` of this module in such a test."""

from __future__ import annotations

from collections.abc import Callable, Sequence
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


def All(*conditions: Callable[[], object]) -> bool | NoValue:
    """False at the first false condition, and, as with ``and``, no condition after it runs; else
    no value when one gave no value; else True."""
    values: list[object] = []
    for condition in conditions:
        values.append(condition())
        if values[-1] is not NO_VALUE and not values[-1]:
            return False
    return NO_VALUE if _holds_no_value(values) else True


def Any(*conditions: Callable[[], object]) -> bool | NoValue:
    """True at the first true condition, and, as with ``or``, no condition after it runs; else no
    value when one gave no value; else False."""
    values: list[object] = []
    for condition in conditions:
        values.append(condition())
        if values[-1] is not NO_VALUE and values[-1]:
            return True
    return NO_VALUE if _holds_no_value(values) else False


def _holds_no_value(values: Sequence[object]) -> bool:
    return any(value is NO_VALUE for value in values)
