"""A solver an acceptance test scripts through the server's own config.

``tz_ps_conductor`` applies ``build_harnessed_solver`` to every solver it registers, through the
``tz_ps_conductor.solver_adapters`` entry point. It wraps a solver only when the config
holds a ``solver_harness`` section naming a control directory, and the image never
installs this package.

A test writes the instruction for the next run into the control directory before it
submits the run, because the run's id does not exist until then. The harness binds that
instruction to the first run it meets by renaming it to the run's id, so a retried
attempt finds it again. A run that finds no instruction goes to the solver it wraps.
This holds only while one test at a time submits runs to the server, and each run a
test submits reaches the harness before the test ends.
"""

from __future__ import annotations

import json
import os
import time
from contextlib import suppress
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, ClassVar, Literal

from pandas import DataFrame
from pydantic import BaseModel, Field, TypeAdapter
from tz_ps_models import RUN_VALUES_COLUMNS, Config, FailureReason, SeriesIdentity
from tz_ps_ports import (
    MeasuresWriter,
    SolveCancelledError,
    SolveError,
    SolveOptionsBuilder,
    Solver,
)
from tz_ps_solver_support import write_run_values
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor.dependencies import get_config

if TYPE_CHECKING:
    from tz_ps_models import SolveOptions
    from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveRequest

_NEXT_RUN = "next.json"
_CANCEL_POLL_SECONDS = 0.1
# Three times tests/support/waits.TIMEOUT_SECONDS. It must be longer than any scenario takes
# to send its cancel, which can be more than one wait: one scenario waits for a second run
# to end before it cancels the first. A run still solving after it belongs to a scenario
# that failed before its cancel, and would otherwise hold one of the shared server's run
# slots for the rest of the session.
_GIVE_UP_SECONDS = 540.0


class SolverHarnessConfig(Config):
    key: ClassVar[str] = "solver_harness"

    control_directory: Path | None = None


class ReportedOutput(BaseModel):
    component_type: str
    component: str
    attribute: str
    values: list[Annotated[float, Field(allow_inf_nan=False)]]


class Report(BaseModel):
    """The run solves nothing and reports ``outputs`` on the network it was given."""

    kind: Literal["report"] = "report"
    outputs: list[ReportedOutput]


class SolveUntilCancelled(BaseModel):
    kind: Literal["solve_until_cancelled"] = "solve_until_cancelled"


Instruction = Annotated[Report | SolveUntilCancelled, Field(discriminator="kind")]
_INSTRUCTION: TypeAdapter[Instruction] = TypeAdapter(Instruction)


def write_next_run_instruction(control_directory: Path, instruction: Instruction | None) -> None:
    """None takes back an instruction no run has taken, so the next run is solved."""
    target = control_directory / _NEXT_RUN
    if instruction is None:
        target.unlink(missing_ok=True)
        return
    control_directory.mkdir(parents=True, exist_ok=True)
    # Renamed into place, so the harness never reads a file half written.
    written = target.with_suffix(".writing")
    written.write_bytes(_INSTRUCTION.dump_json(instruction))
    os.replace(written, target)


def is_next_run_instructed(control_directory: Path) -> bool:
    return (control_directory / _NEXT_RUN).exists()


def is_run_instruction_claimed(control_directory: Path, run_id: str) -> bool:
    """True once the run has reached the harness, which a test can wait for before it
    cancels a run told to solve until cancelled."""
    return _build_claimed_path(control_directory, run_id).exists()


def _build_claimed_path(control_directory: Path, run_id: str) -> Path:
    return control_directory / f"{run_id}.json"


def build_harnessed_solver(solver: Solver) -> Solver:
    control_directory = get_config(SolverHarnessConfig).control_directory
    return solver if control_directory is None else SolverHarness(solver, control_directory)


class SolverHarness(Solver, SolveOptionsBuilder, MeasuresWriter):
    """The runner and the measures backfill find what a solver offers with ``isinstance``,
    so the harness offers both and forwards each to the solver it wraps."""

    def __init__(
        self,
        solver: Solver,
        control_directory: Path,
        *,
        give_up_after_seconds: float = _GIVE_UP_SECONDS,
    ) -> None:
        self.framework = solver.framework
        self._solver = solver
        self._control_directory = control_directory
        self._give_up_after_seconds = give_up_after_seconds

    def is_provisioned(self) -> bool:
        return self._solver.is_provisioned()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        if isinstance(self._solver, SolveOptionsBuilder):
            return self._solver.build_solve_options(declared)
        return declared

    def write_measures(self, request: MeasuresRequest) -> None:
        if not isinstance(self._solver, MeasuresWriter):
            raise SolveError(
                FailureReason.SOLVER_ERROR,
                f"the {self.framework} solver cannot work out the measures of a solved network",
            )
        self._solver.write_measures(request)

    def solve(self, request: SolveRequest) -> NetworkHandover:
        instruction = self._find_instruction(request.solve_id)
        if instruction is None:
            return self._solver.solve(request)
        if isinstance(instruction, Report):
            return _write_reported_handover(request, instruction)
        deadline = time.monotonic() + self._give_up_after_seconds
        while not request.cancellation.is_cancelled():
            if time.monotonic() >= deadline:
                raise SolveError(
                    FailureReason.SOLVER_ERROR,
                    f"the run was told to solve until cancelled, and no cancel came in "
                    f"{self._give_up_after_seconds} seconds",
                )
            time.sleep(_CANCEL_POLL_SECONDS)
        raise SolveCancelledError

    def _find_instruction(self, run_id: str) -> Instruction | None:
        claimed = _build_claimed_path(self._control_directory, run_id)
        if not claimed.exists():
            with suppress(FileNotFoundError):
                os.replace(self._control_directory / _NEXT_RUN, claimed)
        if not claimed.exists():
            return None
        return _INSTRUCTION.validate_json(claimed.read_bytes())


def _write_reported_handover(request: SolveRequest, report: Report) -> NetworkHandover:
    with request.input_handover.open_topology_for_read() as stream:
        given = json.loads(stream.read())
    handover = write_solved_handover(
        request.output_handover,
        metadata=given.get("metadata", {}),
        timesteps=tuple(given.get("timesteps", ())),
        statics=given.get("parameters", []),
        series={
            SeriesIdentity(output.component_type, output.component, output.attribute): (
                output.values
            )
            for output in report.outputs
        },
    )
    if handover.run_values is not None:
        write_run_values(handover, DataFrame(columns=list(RUN_VALUES_COLUMNS)), (), None)
    return handover
