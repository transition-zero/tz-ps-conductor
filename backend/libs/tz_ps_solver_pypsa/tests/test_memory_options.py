from __future__ import annotations

import importlib.util
import json
import re
from collections.abc import Sequence
from dataclasses import replace
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    Framework,
    InvalidSolveParamsError,
    LogLine,
    LogSource,
    NetworkModel,
    ObjectKey,
)
from tz_ps_ports import NetworkHandover, SolveError, SolverDependencies, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa.solver import PyPSASolver
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

_LIMITS_AS_BOUNDS = {"limits_as_bounds": True}
_SPARSE_KIRCHHOFF = {"sparse_kirchhoff": True}


class _KeptLog:
    def __init__(self) -> None:
        self.lines: list[LogLine] = []

    def write(self, lines: Sequence[LogLine]) -> None:
        self.lines.extend(lines)

    def find_composer_line(self, fragment: str) -> str | None:
        return next(
            (
                line.text
                for line in self.lines
                if line.source is LogSource.CONDUCTOR and fragment in line.text
            ),
            None,
        )


def _meshed_network(*generators: dict[str, Any]) -> NetworkModel:
    """Three buses in a ring of lines, the load at c, and by default a cheap generator at a
    and a dear one at b, so the ring's flows follow the reactances."""
    return NetworkModel.model_validate(
        {
            "name": "ring",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ["t0", "t1", "t2"],
            "components": [
                {"component_type": "Bus", "name": "a"},
                {"component_type": "Bus", "name": "b"},
                {"component_type": "Bus", "name": "c"},
                {"component_type": "Load", "name": "load", "bus": "c", "p_set": [120, 150, 90]},
                *(
                    generators
                    or (
                        {
                            "component_type": "Generator",
                            "name": "cheap",
                            "bus": "a",
                            "p_nom": 100,
                            "marginal_cost": 10,
                        },
                        {
                            "component_type": "Generator",
                            "name": "dear",
                            "bus": "b",
                            "p_nom": 200,
                            "marginal_cost": 30,
                        },
                    )
                ),
                *(
                    {
                        "component_type": "Line",
                        "name": name,
                        "bus0": bus0,
                        "bus1": bus1,
                        "x": x,
                        "s_nom": 80,
                    }
                    for name, bus0, bus1, x in (
                        ("ab", "a", "b", 0.1),
                        ("bc", "b", "c", 0.2),
                        ("ac", "a", "c", 0.15),
                    )
                ),
            ],
        }
    )


def _solve(
    model: NetworkModel, params: dict[str, Any], log: _KeptLog | None = None
) -> NetworkHandover:
    store = InMemoryObjectStore()
    source = NetworkHandover(
        store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
    )
    write_input_handover(source, model)
    request = SolveRequest(
        "run-1",
        params,
        source,
        NetworkHandover(
            store, topology=ObjectKey("out/topology.json"), series=ObjectKey("out/series.parquet")
        ),
        method="optimize",
    )
    if log is not None:
        request = replace(request, log=log)
    return PyPSASolver(SolverDependencies(object_store=InMemoryObjectStore())).solve(request)


def _objective(handover: NetworkHandover) -> float:
    with handover.open_topology_for_read() as stream:
        return float(json.loads(stream.read().decode("utf-8"))["metadata"][OBJECTIVE])


def _line_flows(handover: NetworkHandover) -> list[float]:
    with open_connection(handover, None) as connection:
        found = connection.execute(
            "SELECT value FROM read_parquet('handover://series') WHERE component_type = 'Line' "
            "AND attribute = 'p0' ORDER BY component_name, timestep_index"
        ).fetchall()
    return [float(value) for (value,) in found]


def _moved_and_kept(log: _KeptLog) -> tuple[int, int]:
    line = log.find_composer_line("limit rows to variable bounds")
    assert line is not None, [entry.text for entry in log.lines]
    found = re.search(r"Moved ([\d,]+) limit rows to variable bounds; kept ([\d,]+)", line)
    assert found is not None, line
    return int(found[1].replace(",", "")), int(found[2].replace(",", ""))


def test_both_options_are_highs_only_and_only_sparse_kirchhoff_is_on_unless_chosen() -> None:
    # Arrange
    offered = Framework.get(FRAMEWORK_NAME).solve_options

    # Act
    defaults = [offered.get_option(name).default for name in _LIMITS_AS_BOUNDS | _SPARSE_KIRCHHOFF]
    with pytest.raises(InvalidSolveParamsError) as raised:
        offered.validate_params({"solver": "gurobi", **_LIMITS_AS_BOUNDS, **_SPARSE_KIRCHHOFF})

    # Assert
    assert defaults == [False, True]
    assert sorted(failure.param for failure in raised.value.failures) == [
        "limits_as_bounds",
        "sparse_kirchhoff",
    ]


@requires_pypsa
def test_limits_as_bounds_moves_the_limit_rows_to_variable_bounds() -> None:
    # Arrange
    log = _KeptLog()

    # Act
    _solve(_meshed_network(), _LIMITS_AS_BOUNDS, log)

    # Assert
    moved, kept = _moved_and_kept(log)
    assert moved > 0
    assert kept == 0


@requires_pypsa
def test_limits_as_bounds_gives_the_dispatch_of_a_plain_solve() -> None:
    # Act
    plain = _solve(_meshed_network(), {})
    bounded = _solve(_meshed_network(), _LIMITS_AS_BOUNDS)

    # Assert
    assert _objective(bounded) == pytest.approx(_objective(plain), rel=1e-9)
    assert _line_flows(bounded) == pytest.approx(_line_flows(plain), abs=1e-6)


@requires_pypsa
def test_limits_as_bounds_leaves_a_quadratic_model_unchanged() -> None:
    # Arrange
    log = _KeptLog()
    quadratic = _meshed_network(
        {
            "component_type": "Generator",
            "name": "curved",
            "bus": "c",
            "p_nom": 400,
            "marginal_cost": 10,
            "marginal_cost_quadratic": 0.05,
        }
    )

    # Act
    _solve(quadratic, _LIMITS_AS_BOUNDS, log)

    # Assert
    assert log.find_composer_line("limit rows to variable bounds") is None
    assert log.find_composer_line("the objective is quadratic") is not None


@requires_pypsa
def test_a_network_short_of_capacity_stays_infeasible_with_limits_as_bounds() -> None:
    # Arrange
    short = _meshed_network(
        {
            "component_type": "Generator",
            "name": "small",
            "bus": "c",
            "p_nom": 50,
            "marginal_cost": 10,
        }
    )

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(short, _LIMITS_AS_BOUNDS)

    # Assert
    assert raised.value.reason is FailureReason.INFEASIBLE


@requires_pypsa
def test_a_minimum_above_the_maximum_stays_infeasible_with_limits_as_bounds() -> None:
    """linopy refuses a variable whose lower bound is above its upper, so these rows must
    stay rows for HiGHS to report the model infeasible."""
    # Arrange
    log = _KeptLog()
    crossed = _meshed_network(
        {
            "component_type": "Generator",
            "name": "crossed",
            "bus": "c",
            "marginal_cost": 10,
            "p_nom": 400,
            "p_min_pu": 0.8,
            "p_max_pu": 0.5,
        }
    )

    # Act
    with pytest.raises(SolveError) as raised:
        _solve(crossed, _LIMITS_AS_BOUNDS, log)

    # Assert
    assert raised.value.reason is FailureReason.INFEASIBLE
    assert _moved_and_kept(log)[1] > 0


@requires_pypsa
def test_sparse_kirchhoff_gives_the_flows_of_a_plain_solve() -> None:
    # Act
    plain = _solve(_meshed_network(), {})
    sparse = _solve(_meshed_network(), _SPARSE_KIRCHHOFF)

    # Assert
    assert _objective(sparse) == pytest.approx(_objective(plain), rel=1e-9)
    assert _line_flows(sparse) == pytest.approx(_line_flows(plain), abs=1e-6)


@requires_pypsa
def test_both_options_together_give_the_flows_of_a_plain_solve() -> None:
    # Act
    plain = _solve(_meshed_network(), {})
    both = _solve(_meshed_network(), _LIMITS_AS_BOUNDS | _SPARSE_KIRCHHOFF)

    # Assert
    assert _objective(both) == pytest.approx(_objective(plain), rel=1e-9)
    assert _line_flows(both) == pytest.approx(_line_flows(plain), abs=1e-6)


def _pypsa_ring() -> Any:
    """Four buses in a ring with a chord, a phase-shifting transformer, and one line out of
    service, so each part of the KVL build is reached."""
    import pypsa

    network = pypsa.Network()
    network.set_snapshots(range(2))
    network.add("Bus", ["a", "b", "c", "d"], v_nom=110)
    network.add("Bus", "a_low", v_nom=110)
    network.add("Load", "load", bus="c", p_set=[50, 70])
    network.add("Generator", "gen", bus="a", p_nom=200, marginal_cost=10)
    for name, bus0, bus1, x in (
        ("ab", "a", "b", 0.1),
        ("bc", "b", "c", 0.2),
        ("cd", "c", "d", 0.15),
        ("da", "d", "a", 0.12),
        ("ac", "a", "c", 0.3),
        ("bd", "b", "d", 0.25),
        ("low_c", "a_low", "c", 0.2),
    ):
        network.add("Line", name, bus0=bus0, bus1=bus1, x=x, s_nom=100)
    network.lines.loc["bd", "active"] = False
    network.add(
        "Transformer", "shifter", bus0="a", bus1="a_low", x=0.05, s_nom=100, phase_shift=5.0
    )
    return network


def _kirchhoff_rows(network: Any) -> tuple[dict[tuple[int, int], tuple[Any, float]], int]:
    import numpy as np

    model = network.optimize.create_model()
    rows = model.constraints["Kirchhoff-Voltage-Law"]
    variables = rows.lhs.vars.transpose("snapshot", "cycle", "_term").values
    coefficients = rows.lhs.coeffs.transpose("snapshot", "cycle", "_term").values
    right = rows.rhs.transpose("snapshot", "cycle").values
    kept = (variables != -1) & (np.nan_to_num(coefficients) != 0)
    terms = {
        (snapshot, cycle): (
            sorted(
                zip(
                    variables[snapshot, cycle][kept[snapshot, cycle]].tolist(),
                    np.round(coefficients[snapshot, cycle][kept[snapshot, cycle]], 9).tolist(),
                    strict=True,
                )
            ),
            round(float(right[snapshot, cycle]), 9),
        )
        for snapshot in range(variables.shape[0])
        for cycle in range(variables.shape[1])
    }
    return terms, rows.lhs.nterm


@requires_pypsa
def test_the_sparse_build_writes_the_kirchhoff_rows_pypsa_writes() -> None:
    """The guard on a PyPSA upgrade: the sparse build reads PyPSA's cycle matrix and window,
    so a change to either must fail here rather than solve a different model."""
    from tz_ps_solver_pypsa._sparse_kirchhoff import SPARSE_KIRCHHOFF

    # Arrange
    pypsa_rows, pypsa_terms = _kirchhoff_rows(_pypsa_ring())

    # Act
    token = SPARSE_KIRCHHOFF.set(True)
    try:
        sparse_rows, sparse_terms = _kirchhoff_rows(_pypsa_ring())
    finally:
        SPARSE_KIRCHHOFF.reset(token)

    # Assert
    assert sparse_rows == pypsa_rows
    assert sparse_terms < pypsa_terms


@requires_pypsa
def test_pypsa_builds_its_own_kirchhoff_rows_after_a_sparse_solve() -> None:
    # Arrange
    _solve(_meshed_network(), _SPARSE_KIRCHHOFF)

    # Act
    _, terms = _kirchhoff_rows(_pypsa_ring())

    # Assert
    branches = 6 + 1  # the active lines and the transformer
    assert terms == branches


@requires_pypsa
def test_a_run_that_leaves_sparse_kirchhoff_out_never_builds_pypsa_s_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tz_ps_solver_pypsa import _sparse_kirchhoff

    # Arrange
    def refuse(*_: object) -> None:
        raise AssertionError("PyPSA's dense Kirchhoff build ran")

    monkeypatch.setattr(_sparse_kirchhoff, "_pypsa_builder", refuse)

    # Act
    written = _solve(_meshed_network(), {})

    # Assert
    assert _objective(written) > 0


@requires_pypsa
def test_a_run_with_sparse_kirchhoff_off_builds_pypsa_s_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tz_ps_solver_pypsa import _sparse_kirchhoff

    # Arrange
    built: list[object] = []
    pypsa_builder = _sparse_kirchhoff._pypsa_builder

    def record(*arguments: Any) -> None:
        built.append(arguments)
        pypsa_builder(*arguments)

    monkeypatch.setattr(_sparse_kirchhoff, "_pypsa_builder", record)

    # Act
    _solve(_meshed_network(), {"sparse_kirchhoff": False})

    # Assert
    assert built
