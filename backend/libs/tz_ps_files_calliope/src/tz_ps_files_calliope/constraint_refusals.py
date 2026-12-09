"""What the compiler of a custom constraint answers when it cannot compile one.

The writer and the solver both compile a network's constraints, so this error carries
the facts and neither caller's words: each translates it at its own boundary, the writer
into located problems and the solver into its own failure.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import NamedTuple


class ConstraintRefusal(NamedTuple):
    """``diagnosis`` opens mid-sentence, so a caller can put its own subject in front."""

    name: str
    diagnosis: str

    @property
    def detail(self) -> str:
        return f"Custom constraint `{self.name}` {self.diagnosis}."


class UnresolvedConstraintsError(Exception):
    def __init__(self, refusals: Iterable[ConstraintRefusal]) -> None:
        self.refusals = tuple(refusals)
        super().__init__(" ".join(refusal.detail for refusal in self.refusals))

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[UnresolvedConstraintsError], tuple[tuple[ConstraintRefusal, ...]]]:
        return (type(self), (self.refusals,))


def build_refusal_error(name: str, diagnosis: str) -> UnresolvedConstraintsError:
    """One constraint's refusal, for a raise site that has found the one."""
    return UnresolvedConstraintsError((ConstraintRefusal(name, diagnosis),))
