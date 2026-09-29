"""No NetworkModel crosses the Solver port or the runner's publish.

#208 §11 asks for a test on the signatures rather than on the behaviour: a fake solver
that ignores its argument reports nothing about what the port permits.

``NetworkWarehouse.update`` is not among them, and names a ``NetworkModel`` on purpose:
a person's save still hands one over, and the last test here is what proves the check
would fail rather than pass over an annotation it cannot read. What must never hold one
is the publish, which is why ``LocalSolveWorker._update_the_network`` stands in its place.
"""

from __future__ import annotations

import typing
from collections.abc import Callable
from dataclasses import fields

import pytest
from tz_ps_datawarehouse import NetworkWarehouse
from tz_ps_ports import SolveAttempt, Solver, SolveRequest
from tz_ps_runner.worker import LocalSolveWorker


def _annotations_of(function: Callable[..., object]) -> list[str]:
    return [str(hint) for hint in typing.get_type_hints(function).values()]


@pytest.mark.parametrize(
    "function",
    [
        Solver.solve,
        NetworkWarehouse.write_handover,
        LocalSolveWorker._update_the_network,
    ],
    ids=["solve", "write_handover", "publish"],
)
def test_no_argument_or_answer_names_a_network_model(function: Callable[..., object]) -> None:
    assert [
        annotation for annotation in _annotations_of(function) if "NetworkModel" in annotation
    ] == []


def test_a_solve_request_carries_no_network_model() -> None:
    assert [field.name for field in fields(SolveRequest) if "NetworkModel" in str(field.type)] == []


def test_a_solve_attempt_carries_no_network_model() -> None:
    """A DBOS step writes this value into its system database, so a model here would
    be a year of hourly numbers in a checkpoint."""
    hints = typing.get_type_hints(SolveAttempt)
    assert [name for name, hint in hints.items() if "NetworkModel" in str(hint)] == []


def test_the_check_above_finds_a_network_model_where_one_really_crosses() -> None:
    """``update`` takes a whole model in one arm of its content union on purpose, so it
    is what proves the assertions above would fail rather than pass over an annotation
    they cannot read."""
    assert [
        annotation
        for annotation in _annotations_of(NetworkWarehouse.update)
        if "NetworkModel" in annotation
    ]
