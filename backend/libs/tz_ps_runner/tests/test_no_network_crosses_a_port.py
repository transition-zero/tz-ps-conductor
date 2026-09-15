"""No NetworkModel crosses the Solver port or the warehouse's authored write.

#208 §11 asks for a test on the signatures rather than on the behaviour: a fake solver
that ignores its argument reports nothing about what the port permits.
"""

from __future__ import annotations

import typing
from collections.abc import Callable
from dataclasses import fields

import pytest
from tz_ps_datawarehouse import NetworkWarehouse
from tz_ps_ports import SolveAttempt, Solver, SolveRequest


def _annotations_of(function: Callable[..., object]) -> list[str]:
    return [str(each) for each in typing.get_type_hints(function).values()]


@pytest.mark.parametrize(
    "function",
    [
        Solver.solve,
        NetworkWarehouse.update_from_handover,
        NetworkWarehouse.update_with_status,
        NetworkWarehouse.write_handover,
    ],
    ids=["solve", "update_from_handover", "update_with_status", "write_handover"],
)
def test_no_argument_or_answer_names_a_network_model(function: Callable[..., object]) -> None:
    assert [each for each in _annotations_of(function) if "NetworkModel" in each] == []


def test_a_solve_request_carries_no_network_model() -> None:
    assert [each.name for each in fields(SolveRequest) if "NetworkModel" in str(each.type)] == []


def test_a_solve_attempt_carries_no_network_model() -> None:
    """A DBOS step writes this value into its system database, so a model here would
    be a year of hourly numbers in a checkpoint."""
    hints = typing.get_type_hints(SolveAttempt)
    assert [name for name, each in hints.items() if "NetworkModel" in str(each)] == []


def test_the_check_above_finds_a_network_model_where_one_really_crosses() -> None:
    """``update`` takes a whole model on purpose, so it is what proves that the three
    assertions above would fail rather than pass over an annotation they cannot read."""
    assert [each for each in _annotations_of(NetworkWarehouse.update) if "NetworkModel" in each]
