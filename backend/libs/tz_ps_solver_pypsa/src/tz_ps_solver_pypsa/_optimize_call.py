"""Turns a run's ``solve_params`` into the keyword arguments of ``Network.optimize``.

Only a name the framework declares is read, so an unknown key never reaches PyPSA. With
no params the call on a linear network is ``optimize(solver_name='highs',
solver_options={'solver': 'hipo'}, io_api='direct', set_names=False,
include_objective_constant=False, assign_all_duals=True)``; ``pass_names_to_solver`` is
HiGHS's, and a run may turn it on. ``assign_all_duals`` is on unless a run turns it off.
"""

from __future__ import annotations

import importlib.metadata
from collections.abc import Collection, Mapping
from typing import TYPE_CHECKING, Any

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

if TYPE_CHECKING:
    import pypsa

_QUADRATIC_COST = "marginal_cost_quadratic"

_TZ_HIGHS_DISTRIBUTION = "tz-highspy"


def build_optimize_arguments(
    params: Mapping[str, object], *, default_algorithm: str | None
) -> dict[str, Any]:
    """HiGHS gets the model directly, not through an LP file that HiGHS parses with every
    name and linopy reads back whole, which peaks higher and runs slower. Without
    ``pass_names_to_solver`` HiGHS logs rows and columns by index. Another solver keeps the file
    route, the one tested with it. ``default_algorithm`` applies when the run chose none."""
    arguments: dict[str, Any] = {}
    solver = params.get(SOLVER) or HIGHS
    arguments["solver_name"] = solver
    if solver == HIGHS:
        if solver_options := _build_highs_options(params, default_algorithm):
            arguments["solver_options"] = solver_options
        arguments |= {"io_api": "direct", "set_names": params.get(PASS_NAMES_TO_SOLVER) is True}
    arguments[INCLUDE_OBJECTIVE_CONSTANT] = False
    arguments[ASSIGN_ALL_DUALS] = params.get(ASSIGN_ALL_DUALS) is not False
    for name in PYPSA_KEYWORD_OPTIONS:
        if params.get(name) is not None:
            arguments[name] = params[name]
    return arguments


def find_default_algorithm(
    network: pypsa.Network, accepted_algorithms: Collection[str]
) -> str | None:
    """The algorithm option declares no default, so this is the one place it is decided.
    HiPO, unless the installed HiGHS refuses it or the objective is quadratic: HiPO has no
    crossover for a QP, and HiGHS's own choice, its active-set QP solver, answers exactly."""
    if HIPO not in accepted_algorithms or _has_quadratic_cost(network):
        return None
    return HIPO


def describe_optimize_call(arguments: Mapping[str, object]) -> str:
    listed = ", ".join(f"{name}={value!r}" for name, value in arguments.items())
    return f"Solving with optimize({listed})"


def build_solver_banner(arguments: Mapping[str, object]) -> str | None:
    """HiGHS's own banner, which names its version, no longer reaches the run log."""
    if arguments.get("solver_name", HIGHS) != HIGHS:
        return None
    import highspy

    banner = f"Solving with HiGHS {highspy.Highs().version()}"  # type: ignore[no-untyped-call]
    # TZ-HiGHS keeps upstream's import name and version(), so only its distribution's
    # metadata tells the two apart.
    try:
        tz_highs = importlib.metadata.version(_TZ_HIGHS_DISTRIBUTION)
    except importlib.metadata.PackageNotFoundError:
        return banner
    return f"{banner} (TZ-HiGHS {tz_highs.partition('+')[0]})"


_HIGHS_NAMES = {
    ALGORITHM: "solver",
    THREADS: "threads",
    TIME_LIMIT: "time_limit",
    MIP_GAP: "mip_rel_gap",
}


def _build_highs_options(
    params: Mapping[str, object], default_algorithm: str | None
) -> dict[str, object]:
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
    if default_algorithm is not None:
        chosen.setdefault("solver", default_algorithm)
    if (crossover := params.get(CROSSOVER)) is not None:
        chosen["run_crossover"] = "on" if crossover else "off"
    return chosen


def _has_quadratic_cost(network: pypsa.Network) -> bool:
    for component in network.components:
        static = component.static
        if _QUADRATIC_COST in static.columns and static[_QUADRATIC_COST].fillna(0).ne(0).any():
            return True
        varying = component.dynamic.get(_QUADRATIC_COST)
        if varying is not None and varying.fillna(0).ne(0).to_numpy().any():
            return True
    return False
