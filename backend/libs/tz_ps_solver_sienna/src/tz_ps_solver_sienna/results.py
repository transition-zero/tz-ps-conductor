"""The runtime's results, placed on the components they belong to.

``results.parquet`` names a component by the name the run directory's document gives it,
which is Composer's name, except a TransformerCircuit: the document gives a circuit no
name, so the runtime names it by its Sienna id.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final

import pandas as pd
from tz_ps_models import OBJECTIVE, SERIES_COLUMNS, SOLVE_TIME, FailureReason, NetworkModel
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, SolveError, SolveLimits
from tz_ps_sienna.ids import find_id
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    build_output_document,
    open_connection,
)

RESULTS: Final = "results.parquet"
_NAMED_BY_ID: Final = "TransformerCircuit"
_COMPONENT_TYPE, _COMPONENT_NAME, _ATTRIBUTE, _TIMESTEP_INDEX, _VALUE = SERIES_COLUMNS


def build_result_metadata(result: Mapping[str, Any]) -> dict[str, MetadataValue]:
    """The objective, the solve time, and each package the runtime loaded, as
    ``<package>.jl version``: its version and git tree hash."""
    metadata: dict[str, MetadataValue] = {
        OBJECTIVE: float(result["objective"]),
        SOLVE_TIME: float(result["solve_time"]),
    }
    for package, held in sorted(result.get("versions", {}).items()):
        metadata[f"{package}.jl version"] = f"{held['version']}, tree {held['git_tree_sha1']}"
    return metadata


def read_rows(
    run_directory: Path, handover: NetworkHandover, limits: SolveLimits | None
) -> pd.DataFrame:
    """Through a handover's connection, so the read keeps the solve's memory limit."""
    path = (run_directory / RESULTS).as_posix()
    with open_connection(handover, limits) as connection:
        rows: pd.DataFrame = connection.execute(
            f"SELECT {', '.join(SERIES_COLUMNS)} FROM read_parquet(?)", [path]
        ).fetchdf()
    return rows


def build_solved_frames(
    rows: pd.DataFrame, model: NetworkModel, timesteps: Sequence[str]
) -> tuple[SolvedFrame, ...]:
    """Raises a solver error naming the first row that no component of ``model`` holds."""
    placed = rows.assign(**{_COMPONENT_NAME: _list_component_names(rows, model)})
    frames = []
    for (component_type, attribute), group in placed.groupby(
        [_COMPONENT_TYPE, _ATTRIBUTE], sort=True
    ):
        _validate_placement(str(component_type), str(attribute), group, len(timesteps))
        frames.append(
            SolvedFrame(str(component_type), str(attribute), _build_frame(group, timesteps))
        )
    return tuple(frames)


def _validate_placement(
    component_type: str, attribute: str, group: pd.DataFrame, timestep_count: int
) -> None:
    # Without it, a repeated row raises pandas' ValueError in the pivot, and the reindex
    # drops a row past the last timestep without a word.
    repeated = group[group.duplicated([_COMPONENT_NAME, _TIMESTEP_INDEX])]
    outside = group[(group[_TIMESTEP_INDEX] < 0) | (group[_TIMESTEP_INDEX] >= timestep_count)]
    for rows, problem in ((repeated, "twice"), (outside, f"of {timestep_count}")):
        if not rows.empty:
            name, index = rows.iloc[0][_COMPONENT_NAME], rows.iloc[0][_TIMESTEP_INDEX]
            raise SolveError(
                FailureReason.SOLVER_ERROR,
                f"the Sienna runtime wrote {attribute} for {component_type} {name!r} at "
                f"timestep {index} {problem}",
            )


def _list_component_names(rows: pd.DataFrame, model: NetworkModel) -> list[str]:
    held = {(component.component_type, component.name) for component in model.components}
    circuits = {
        str(find_id(component)): component.name
        for component in model.components
        if component.component_type == _NAMED_BY_ID
    }
    names = []
    for component_type, name, attribute in zip(
        rows[_COMPONENT_TYPE], rows[_COMPONENT_NAME], rows[_ATTRIBUTE], strict=True
    ):
        found = circuits.get(name) if component_type == _NAMED_BY_ID else name
        if found is None or (component_type, found) not in held:
            raise SolveError(
                FailureReason.SOLVER_ERROR,
                f"the Sienna runtime wrote {attribute} for {component_type} {name!r}, which "
                "the network does not hold",
            )
        names.append(found)
    return names


def _build_frame(group: pd.DataFrame, timesteps: Sequence[str]) -> pd.DataFrame:
    frame = group.pivot(index=_TIMESTEP_INDEX, columns=_COMPONENT_NAME, values=_VALUE)
    frame = frame.reindex(range(len(timesteps)))
    frame.index = pd.Index(list(timesteps))
    frame.columns = pd.Index([str(column) for column in frame.columns])
    return frame


def build_solved_network(
    model: NetworkModel,
    timesteps: Sequence[str],
    metadata: Mapping[str, MetadataValue],
    frames: tuple[SolvedFrame, ...],
) -> SolvedNetwork:
    document = build_output_document(
        framework_name=model.framework_name, metadata=metadata, timesteps=timesteps, parameters=()
    )
    return SolvedNetwork(document, frames)
