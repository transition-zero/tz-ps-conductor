"""Turns a run's ``solve_params`` into the keyword arguments of ``Network.optimize``.

Only a name the framework declares is read, so an unknown key never reaches PyPSA. With
no params the call is ``optimize(solver_name='highs', solver_options={'solver': 'hipo'},
io_api='direct', set_names=False, include_objective_constant=False,
assign_all_duals=True)``; ``pass_names_to_solver`` is HiGHS's, and a run may turn it on.
``assign_all_duals`` is on unless a run turns it off. An unchosen algorithm is HiPO.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_pypsa.solve_options import (
    ALGORITHM,
    ASSIGN_ALL_DUALS,
    CROSSOVER,
    HIGHS,
    HIGHS_SOLVER_OPTIONS,
    HIPO,
    INCLUDE_OBJECTIVE_CONSTANT,
    MIP_GAP,
    PASS_NAMES_TO_SOLVER,
    PYPSA_KEYWORD_OPTIONS,
    SOLVER,
    SOLVER_OPTIONS,
    THREADS,
    TIME_LIMIT,
)


def build_optimize_arguments(params: Mapping[str, object]) -> dict[str, Any]:
    """HiGHS gets the model directly, not through an LP file that HiGHS parses with every
    name and linopy reads back whole, which peaks higher and runs slower. Without
    ``pass_names_to_solver`` HiGHS logs rows and columns by index. Another solver keeps the file
    route, the one tested with it."""
    arguments: dict[str, Any] = {}
    solver = params.get(SOLVER) or HIGHS
    arguments["solver_name"] = solver
    if solver == HIGHS:
        if solver_options := _build_highs_options(params):
            arguments["solver_options"] = solver_options
        arguments |= {"io_api": "direct", "set_names": params.get(PASS_NAMES_TO_SOLVER) is True}
    arguments[INCLUDE_OBJECTIVE_CONSTANT] = False
    arguments[ASSIGN_ALL_DUALS] = params.get(ASSIGN_ALL_DUALS) is not False
    for name in PYPSA_KEYWORD_OPTIONS:
        if params.get(name) is not None:
            arguments[name] = params[name]
    return arguments


def describe_optimize_call(arguments: Mapping[str, object]) -> str:
    listed = ", ".join(f"{name}={value!r}" for name, value in arguments.items())
    return f"Solving with optimize({listed})"


def build_solver_banner(arguments: Mapping[str, object]) -> str | None:
    """HiGHS's own banner, which names its version, no longer reaches the run log."""
    if arguments.get("solver_name", HIGHS) != HIGHS:
        return None
    import highspy

    return f"Solving with HiGHS {highspy.Highs().version()}"  # type: ignore[no-untyped-call]


_HIGHS_NAMES = {
    ALGORITHM: "solver",
    THREADS: "threads",
    TIME_LIMIT: "time_limit",
    MIP_GAP: "mip_rel_gap",
}


def _build_highs_options(params: Mapping[str, object]) -> dict[str, object]:
    raw = params.get(SOLVER_OPTIONS)
    chosen: dict[str, object] = (
        {key: value for key, value in raw.items() if key in HIGHS_SOLVER_OPTIONS}
        if isinstance(raw, Mapping)
        else {}
    )
    chosen |= {
        highs_name: params[name]
        for name, highs_name in _HIGHS_NAMES.items()
        if params.get(name) is not None
    }
    chosen.setdefault("solver", HIPO)
    if (crossover := params.get(CROSSOVER)) is not None:
        chosen["run_crossover"] = "on" if crossover else "off"
    return chosen
