"""#208 §11: no NetworkModel crosses the Solver port. Asserted on the signatures.

A year of hourly values is about 110 million numbers, and every type here either
crosses the Solver port or is written into a checkpoint. `SolverDependencies` crosses at
creation rather than per call, and `SolverFactory` cannot stand in for it: a `Callable`
alias answers no type hints, so a walk over it finds nothing and passes for free.
"""

from __future__ import annotations

import dataclasses
import typing
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from tz_ps_models import HandoverKeys, NetworkModel, NetworkVersion, Parameter
from tz_ps_ports import (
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
    HandoverKeys,
)


def _bulk_types_in(subject: Any) -> set[Any]:
    return _reachable_from_every_field(subject).intersection(BULK)


def _reachable_from_every_field(subject: Any) -> set[Any]:
    found: set[Any] = set()
    for annotation in typing.get_type_hints(subject).values():
        _reachable(annotation, found)
    return found


def _reachable(annotation: Any, seen: set[Any]) -> set[Any]:
    """Every type an annotation names, following this backend's own types inwards.

    It walks tz_ps_models as well as tz_ps_ports: a field typed ``NetworkVersion``
    carries a ``NetworkModel``.
    """
    if annotation in seen:
        return seen
    seen.add(annotation)
    for argument in _iterate_arguments(annotation):
        _reachable(argument, seen)
    if _is_one_of_ours(annotation):
        for nested in typing.get_type_hints(annotation).values():
            _reachable(nested, seen)
    return seen


def _iterate_arguments(annotation: Any) -> Iterator[Any]:
    """A ``Callable``'s parameters arrive as one list, which is no type itself."""
    for argument in typing.get_args(annotation):
        if isinstance(argument, list):
            yield from argument
        else:
            yield argument


def _is_one_of_ours(annotation: Any) -> bool:
    """``typing.get_type_hints`` refuses a ``NewType``, which ``VersionId`` is."""
    if not isinstance(annotation, type):
        return False
    return annotation.__module__.startswith(("tz_ps_ports", "tz_ps_models"))


@pytest.mark.parametrize("subject", BOUNDARY, ids=lambda subject: subject.__name__)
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

    assert _bulk_types_in(_Regressed) == {NetworkModel, Parameter}


def test_the_walk_finds_a_bulk_type_behind_a_models_type() -> None:
    """A models type holding a NetworkModel is the regression this walk must see."""

    @dataclasses.dataclass(frozen=True)
    class _Regressed:
        request: SolveRequest
        version: NetworkVersion

    assert _bulk_types_in(_Regressed) == {NetworkModel, Parameter}


def test_the_walk_finds_a_bulk_type_a_callable_takes() -> None:
    """A field that answers a callable hides its parameters in a list, not in a type."""

    @dataclasses.dataclass(frozen=True)
    class _Regressed:
        request: SolveRequest
        write: Callable[[NetworkModel], None]

    assert _bulk_types_in(_Regressed) == {NetworkModel, Parameter}


def test_a_request_carries_the_handover_the_solver_writes_to() -> None:
    """#208 §4: the runner makes the keys, so a solver never derives one."""
    fields = {field.name for field in dataclasses.fields(SolveRequest)}

    assert fields == {
        "solve_id",
        "params",
        "method",
        "input_handover",
        "output_handover",
        "log",
        "log_context",
        "cancellation",
    }
