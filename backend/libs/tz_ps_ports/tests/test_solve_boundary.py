"""#208 §11: no NetworkModel crosses the Solver port. Asserted on the signatures.

A year of hourly values is about 110 million numbers, and every type here either
crosses the Solver port or is written into a checkpoint. `SolverDependencies` crosses at
creation rather than per call, and `SolverFactory` cannot stand in for it: a `Callable`
alias answers no type hints, so a walk over it finds nothing and passes for free.
"""

from __future__ import annotations

import dataclasses
import typing
from typing import Any

import pytest
from tz_ps_models import NetworkModel, Parameter
from tz_ps_ports import (
    NetworkHandoverKeys,
    NetworkHandoverStores,
    Published,
    SolveAttempt,
    Solver,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)

BULK = (NetworkModel, Parameter)

BOUNDARY = (
    SolveRequest,
    SolverDependencies,
    SolveAttempt,
    SolveTask,
    Published,
    NetworkHandoverStores,
    NetworkHandoverKeys,
)


def _bulk_types_in(subject: Any) -> set[Any]:
    return _reachable_from_every_field(subject).intersection(BULK)


def _reachable_from_every_field(subject: Any) -> set[Any]:
    found: set[Any] = set()
    for annotation in typing.get_type_hints(subject).values():
        _reachable(annotation, found)
    return found


def _reachable(annotation: Any, seen: set[Any]) -> set[Any]:
    """Every type an annotation names, following this package's own types inwards."""
    if annotation in seen:
        return seen
    seen.add(annotation)
    for argument in typing.get_args(annotation):
        _reachable(argument, seen)
    if getattr(annotation, "__module__", "").startswith("tz_ps_ports"):
        for nested in typing.get_type_hints(annotation).values():
            _reachable(nested, seen)
    return seen


@pytest.mark.parametrize("subject", BOUNDARY, ids=lambda each: each.__name__)
def test_no_bulk_type_crosses_the_boundary(subject: Any) -> None:
    assert _bulk_types_in(subject) == set()


def test_the_solver_takes_and_returns_no_bulk_type() -> None:
    assert _bulk_types_in(Solver.solve) == set()


def test_the_walk_finds_a_bulk_type_that_is_there() -> None:
    """Without this the tests above also pass for a walk that finds nothing at all."""

    @dataclasses.dataclass(frozen=True)
    class _Regressed:
        request: SolveRequest
        solved: NetworkModel | None

    assert _bulk_types_in(_Regressed) == {NetworkModel}
