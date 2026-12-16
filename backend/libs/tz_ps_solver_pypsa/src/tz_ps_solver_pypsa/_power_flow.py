"""PyPSA's non-linear power flow: the results it writes, and the timesteps that did not
converge, written into the output handover."""

from __future__ import annotations

import json
import math
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pandas as pd
from pandas import DataFrame
from tz_ps_models import (
    ComponentType,
    FailureReason,
    LogLine,
    LogSource,
)
from tz_ps_models.values import MetadataValue
from tz_ps_ports import SolveError, SolveLimits, SolveRequest, SolverLog
from tz_ps_pypsa.run_warnings import PF_MAX_ERROR, PF_NOT_CONVERGED
from tz_ps_pypsa.solve_options import DISTRIBUTE_SLACK, SLACK_WEIGHTS, USE_SEED, X_TOL
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    build_output_document,
    write_output_handover,
)

from tz_ps_solver_pypsa._input_handover import read_input_handover
from tz_ps_solver_pypsa._measures import build_measure_values, list_measure_names
from tz_ps_solver_pypsa._solve_log import collect_solve_output
from tz_ps_solver_pypsa._stochastic_scenarios import validate_no_stochastic_scenarios
from tz_ps_solver_pypsa.statics import build_component_types_by_name, list_output_attributes

if TYPE_CHECKING:
    import pypsa

_PF_PARAMETERS = (X_TOL, USE_SEED, DISTRIBUTE_SLACK, SLACK_WEIGHTS)


@dataclass(frozen=True)
class _Convergence:
    not_converged: list[str]
    timestep_count: int
    max_error: float | None
    """The largest error of a sub-network at a timestep where that sub-network converged;
    None when there is none, or it is not a finite number."""


def build_pf_arguments(params: Mapping[str, object]) -> dict[str, Any]:
    """Only a name the method declares is read, so an unknown key never reaches PyPSA."""
    return {name: params[name] for name in _PF_PARAMETERS if params.get(name) is not None}


def solve_power_flow(
    request: SolveRequest, limits: SolveLimits | None, log_poll_seconds: float
) -> None:
    arguments = build_pf_arguments(request.params)
    listed = ", ".join(f"{name}={value!r}" for name, value in arguments.items())
    request.log.write(
        [LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=f"Running pf({listed})")]
    )
    read = read_input_handover(request.input_handover, limits)
    validate_no_stochastic_scenarios(read.network)
    declared_types = build_component_types_by_name(read.model)
    # PyPSA's power flow assigns a new frame to each output it writes, so a frame that is
    # not the one held before is one it wrote; any other is an earlier run's result.
    held = {name: dict(read.network.components[name].dynamic) for name in declared_types}
    scratch = limits.spill_directory if limits is not None else None
    convergence = _run_pf(read.network, arguments, request.log, scratch, log_poll_seconds)
    if convergence.timestep_count and convergence.max_error is None:
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"the power flow converged at no timestep of {convergence.timestep_count}",
        )
    frames = tuple(_iterate_written_frames(declared_types, held, read.network))
    solved = SolvedNetwork(
        document=build_output_document(
            framework_name=read.model.framework_name,
            metadata=_build_metadata(convergence),
            timesteps=[str(snapshot) for snapshot in read.network.snapshots],
            parameters=(),
        ),
        frames=frames,
    )
    if request.output_handover.run_values is not None:
        _clear_unwritten_outputs(read.network, declared_types, held)
        solved = replace(
            solved, run_values=build_measure_values(read.network), measures=list_measure_names()
        )
    write_output_handover(request.output_handover, solved, limits)


def _run_pf(
    network: pypsa.Network,
    arguments: Mapping[str, Any],
    log: SolverLog,
    scratch: Path | None,
    log_poll_seconds: float,
) -> _Convergence:
    """A timestep converged when it converged in every sub-network."""
    _validate_no_dc_lines(network)
    with collect_solve_output(log, scratch, log_poll_seconds):
        result = network.pf(**arguments)
    lines = _build_convergence_lines(result)
    if lines:
        log.write(lines)
    by_sub_network = result["converged"].fillna(False).astype(bool)
    converged = by_sub_network.all(axis=1)
    errors = result["error"].astype(float).where(by_sub_network)
    largest = errors.max(axis=None)
    return _Convergence(
        not_converged=[str(timestep) for timestep in converged.index[~converged]],
        timestep_count=len(converged),
        max_error=float(largest) if math.isfinite(largest) else None,
    )


def _build_convergence_lines(result: Mapping[str, DataFrame]) -> list[LogLine]:
    converged = result["converged"].fillna(False).astype(bool)
    iterations = result["n_iter"].astype(int)
    errors = result["error"].astype(float)
    texts: list[str] = []
    for sub_network in converged.columns:
        flags = converged[sub_network]
        total = len(flags)
        summary = f"sub-network {sub_network}: {flags.sum():,} of {total:,} timesteps converged"
        if flags.any():
            summary += (
                f", at most {iterations.loc[flags, sub_network].max()} iterations"
                f", largest error {errors.loc[flags, sub_network].max():.3g}"
            )
        texts.append(summary)
        texts.extend(
            f"{timestep}, sub-network {sub_network}: did not converge after "
            f"{count} iterations, error {error:.3g}"
            for timestep, count, error in zip(
                flags.index[~flags],
                iterations.loc[~flags, sub_network].to_numpy(),
                errors.loc[~flags, sub_network].to_numpy(),
                strict=True,
            )
        )
    at = datetime.now(UTC)
    return [LogLine(at=at, source=LogSource.CONDUCTOR, text=text) for text in texts]


def _validate_no_dc_lines(network: pypsa.Network) -> None:
    """PyPSA builds the admittance matrix only for an AC sub-network, yet solves every
    sub-network of more than one bus with it, so a sub-network of DC buses fails with an
    `AttributeError`."""
    network.determine_network_topology()
    sub_networks = network.c.sub_networks.static
    joined: list[str] = []
    for sub_network in sub_networks.loc[sub_networks["carrier"] != "AC", "obj"]:
        buses = sub_network.buses_i()
        if len(buses) > 1:
            joined.extend(str(bus) for bus in buses)
    if joined:
        listed = ", ".join(repr(bus) for bus in joined)
        raise SolveError(
            FailureReason.INVALID,
            detail=f"PyPSA's power flow cannot solve DC buses joined by lines: {listed}",
        )


def _build_metadata(convergence: _Convergence) -> dict[str, MetadataValue]:
    metadata: dict[str, MetadataValue] = {PF_NOT_CONVERGED: json.dumps(convergence.not_converged)}
    if convergence.max_error is not None:
        metadata[PF_MAX_ERROR] = convergence.max_error
    return metadata


def _is_written(
    held: Mapping[str, Mapping[str, DataFrame]],
    component_type: str,
    attribute: str,
    frame: DataFrame,
) -> bool:
    return frame is not held[component_type].get(attribute)


def _iterate_written_frames(
    declared_types: Mapping[str, ComponentType],
    held: Mapping[str, Mapping[str, DataFrame]],
    solved: pypsa.Network,
) -> Iterator[SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = solved.components[name].dynamic
        for attribute in list_output_attributes(declared_types[name], dynamic):
            frame = dynamic[attribute]
            if not frame.empty and _is_written(held, name, attribute, frame):
                yield SolvedFrame(name, attribute, frame)


def _clear_unwritten_outputs(
    network: pypsa.Network,
    declared_types: Mapping[str, ComponentType],
    held: Mapping[str, Mapping[str, DataFrame]],
) -> None:
    """The measures then read the network the version will hold: its inputs and the power
    flow's results, without an earlier run's."""
    for name, component_type in declared_types.items():
        component = network.components[name]
        defaults = component.defaults
        static = component.static
        for attribute in list_output_attributes(component_type, static.columns):
            static[attribute] = defaults.at[attribute, "default"]
        dynamic = component.dynamic
        for attribute in list_output_attributes(component_type, dynamic):
            frame = dynamic[attribute]
            if not _is_written(held, name, attribute, frame):
                dynamic[attribute] = pd.DataFrame(index=frame.index, columns=frame.columns[:0])
