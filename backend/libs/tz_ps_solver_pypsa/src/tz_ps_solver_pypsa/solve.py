"""One solve: the input handover in, PyPSA in between, the output handover out."""

from __future__ import annotations

import gc
import logging
import time
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from tz_ps_models import FailureReason, LogLine, LogSource
from tz_ps_ports import SolveError, SolveLimits, SolveRequest
from tz_ps_pypsa.solve_options import HIGHS
from tz_ps_solver_support import write_output_handover

from tz_ps_solver_pypsa._custom_constraints import (
    add_compiled_constraints,
    build_constraint_metadata,
    compile_constraints,
)
from tz_ps_solver_pypsa._input_handover import read_input_handover
from tz_ps_solver_pypsa._optimize_call import (
    build_optimize_arguments,
    build_solver_banner,
    describe_optimize_call,
)
from tz_ps_solver_pypsa._size_estimate import build_memory_warning
from tz_ps_solver_pypsa._solve_log import collect_solve_output
from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network

if TYPE_CHECKING:
    import linopy
    import pandas as pd
    import pypsa

    from tz_ps_solver_pypsa._custom_constraints import CompiledConstraint

logger = logging.getLogger(__name__)

_OPTIMAL_STATUS = "ok"


def solve_handover(
    request: SolveRequest, limits: SolveLimits | None, log_poll_seconds: float
) -> None:
    read = read_input_handover(request.input_handover, limits)
    compiled = compile_constraints(read.network, read.model.constraints)
    arguments = build_optimize_arguments(request.params)
    request.log.write(
        [
            LogLine(at=datetime.now(UTC), source=LogSource.COMPOSER, text=text)
            for text in (describe_optimize_call(arguments), build_solver_banner(arguments))
            if text is not None
        ]
    )
    warning = (
        build_memory_warning(
            read.network, limits.solve_memory_limit_bytes, limits.visible_memory_bytes
        )
        if limits is not None
        else None
    )
    if warning is not None:
        request.log.write([warning])
    scratch = limits.spill_directory if limits is not None else None
    with collect_solve_output(request.log, scratch, log_poll_seconds) as log_file:
        seconds = _optimize(
            read.network, log_file, {**arguments, **_build_extra_functionality(compiled)}
        )
    outcome = SolveMeasurements(
        _get_objective(read.network),
        seconds,
        build_constraint_metadata(read.network, compiled),
    )
    _clear_model(read.network)
    logger.info(
        "run %r solved: objective %s in %.3f seconds",
        request.solve_id,
        outcome.objective,
        outcome.seconds,
    )
    write_output_handover(
        request.output_handover,
        build_solved_network(read.model, read.network, outcome),
        limits,
    )


def _get_objective(pypsa_network: pypsa.Network) -> float:
    """pypsa types the objective optional, so an absent one is a fault."""
    objective = pypsa_network.objective
    if objective is None:
        raise SolveError(
            FailureReason.SOLVER_ERROR, detail="pypsa solved but reported no objective"
        )
    return float(objective)


def _clear_model(pypsa_network: pypsa.Network) -> None:
    """Frees the linopy model and the solver instance it keeps, which together hold most of
    the solve's peak, before the output handover is built. PyPSA has already copied the
    solution and the duals it assigns onto the network's frames, so nothing later reads
    ``n.model``. The model's own reference cycles hold its arrays until a collection."""
    pypsa_network.model.solver = None
    del pypsa_network.model
    gc.collect()


def _optimize(pypsa_network: pypsa.Network, log_file: Path, arguments: Mapping[str, Any]) -> float:
    """Returns the wall-clock seconds the solve took, which nothing else reports.

    ``log_to_console`` stays at its default: the server's console keeps the solver's
    output as well as ``log_fn``.
    """
    started = time.monotonic()
    try:
        status, condition = pypsa_network.optimize(**arguments, log_fn=str(log_file))
    finally:
        _clear_highs_log_file(pypsa_network.model, arguments.get("solver_name", HIGHS))
    if status != _OPTIMAL_STATUS:
        raise SolveError(_as_failure_reason(condition), detail=f"pypsa solve {status}: {condition}")
    return time.monotonic() - started


def _as_failure_reason(condition: str) -> FailureReason:
    # Covers "infeasible_or_unbounded": HiGHS presolve cannot always split the two.
    if condition.startswith("infeasible"):
        return FailureReason.INFEASIBLE
    if condition == "time_limit":
        return FailureReason.TIMED_OUT
    return FailureReason.SOLVER_ERROR


def _clear_highs_log_file(linopy_model: linopy.Model | None, solver_name: object) -> None:
    """HiGHS holds ``log_fn`` open for the life of its instance, which linopy keeps. An
    empty ``log_file`` closes it, so the file can be deleted on Windows. pypsa has no
    model when ``optimize`` raised before building one, and another solver's model has
    no ``setOptionValue``."""
    if solver_name != HIGHS or linopy_model is None:
        return
    highs = linopy_model.solver_model
    if highs is not None:
        highs.setOptionValue("log_file", "")


def _build_extra_functionality(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    """Nothing for a network holding no constraint, so its call is the one it always was."""
    if not compiled:
        return {}

    def add_to_model(network: pypsa.Network, snapshots: pd.Index) -> None:
        add_compiled_constraints(network, snapshots, compiled)

    return {"extra_functionality": add_to_model}
