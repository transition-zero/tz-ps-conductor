"""Turns a run's ``solve_params`` into the keyword arguments of ``Network.optimize``.

Only a name the framework declares is read, so an unknown key never reaches PyPSA. With
no params the call is ``optimize(io_api='direct', set_names=False,
include_objective_constant=False)``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_pypsa.solve_options import (
    CROSSOVER,
    HIGHS,
    HIGHS_SOLVER_OPTIONS,
    INCLUDE_OBJECTIVE_CONSTANT,
    METHOD,
    MIP_GAP,
    PYPSA_KEYWORD_OPTIONS,
    SOLVER,
    SOLVER_OPTIONS,
    THREADS,
    TIME_LIMIT,
)


def build_optimize_arguments(params: Mapping[str, object]) -> dict[str, Any]:
    arguments: dict[str, Any] = {}
    solver = params.get(SOLVER)
    if solver is not None:
        arguments["solver_name"] = solver
    if solver in (None, HIGHS):
        if solver_options := _build_highs_options(params):
            arguments["solver_options"] = solver_options
        arguments |= _HIGHS_DIRECT_IO
    arguments[INCLUDE_OBJECTIVE_CONSTANT] = False
    for name in PYPSA_KEYWORD_OPTIONS:
        if params.get(name) is not None:
            arguments[name] = params[name]
    return arguments


def describe_optimize_call(arguments: Mapping[str, object]) -> str:
    listed = ", ".join(f"{name}={value!r}" for name, value in arguments.items())
    return f"Solving with optimize({listed})"


_HIGHS_DIRECT_IO = {"io_api": "direct", "set_names": False}
"""linopy's default route writes an LP file, which HiGHS parses with every name and linopy
reads back whole, so it peaks higher and runs slower than handing HiGHS the matrices.
HiGHS then logs rows and columns by index. Another solver keeps the file route, the one
tested with it."""

_HIGHS_NAMES = {
    METHOD: "solver",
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
    if (crossover := params.get(CROSSOVER)) is not None:
        chosen["run_crossover"] = "on" if crossover else "off"
    return chosen
