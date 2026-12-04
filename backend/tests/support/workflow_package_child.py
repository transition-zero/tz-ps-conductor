"""Child process for the step package tests: a process that has the package
``held-steps``, which the test process does not have.

Run: python workflow_package_child.py start <state_dir>
     python workflow_package_child.py stop-cleanly <state_dir>
     python workflow_package_child.py continue <state_dir> <run_id>

``start`` runs a workflow whose one step holds until the parent kills this process;
``stop-cleanly`` holds in the same step and then stops the runtime itself;
``continue`` starts the durable runtime, which takes the run over, and waits for its end.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from pathlib import Path

PACKAGE = "held-steps"
RUN_ID = "run_id.txt"
SENTINEL = "holding.sentinel"
HOLD_VARIABLE = "TZ_PS_TEST_HOLD_THE_STEP"
_HOLD_SECONDS = 600
_RUN_SECONDS = 120.0

_STEPS = f"""\
import os
import time
from pathlib import Path

from tz_ps_workflow import step


@step(name="held.hold", version=1)
def hold(value: float, sentinel: str) -> float:
    if os.environ.get("{HOLD_VARIABLE}") == "1":
        Path(sentinel).write_text("holding", encoding="utf-8")
        time.sleep({_HOLD_SECONDS})
    return value + 1.0
"""


def write_step_package(site: Path) -> None:
    """A distribution as pip leaves one, which announces ``held_steps.steps``."""
    package = site / "held_steps"
    package.mkdir(parents=True)
    (package / "__init__.py").touch()
    (package / "steps.py").write_text(_STEPS, encoding="utf-8")
    metadata = site / "held_steps-1.0.dist-info"
    metadata.mkdir()
    (metadata / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {PACKAGE}\nVersion: 1.0\n", encoding="utf-8"
    )
    (metadata / "entry_points.txt").write_text(
        "[tz_ps_workflow.steps]\nheld = held_steps.steps\n", encoding="utf-8"
    )


def _start_the_held_run(state_dir: Path) -> None:
    from held_steps.steps import hold  # type: ignore[import-not-found]
    from tz_ps_testing.workflow_runs import RUN_PROJECT, create_run_project
    from tz_ps_workflow import Var, Workflow

    create_run_project()
    workflow = Workflow("held").add_variable("start", float).add_variable("sentinel", str)
    workflow.add_step("hold", hold, Var("start"), sentinel=Var("sentinel"))
    run = workflow.run(project=RUN_PROJECT, start=1.0, sentinel=str(state_dir / SENTINEL))
    (state_dir / RUN_ID).write_text(run.run_id, encoding="utf-8")


def _start(state_dir: Path) -> None:
    _start_the_held_run(state_dir)
    time.sleep(_HOLD_SECONDS)


def _stop_cleanly(state_dir: Path) -> None:
    """Leaves through ``os._exit``, because the held step holds a worker thread that the stop
    does not end, and a normal exit waits for that thread."""
    from tz_ps_conductor.dependencies import stop_runner

    _start_the_held_run(state_dir)
    _wait_for_the_step(state_dir)
    stop_runner()
    os._exit(0)


def _wait_for_the_step(state_dir: Path) -> None:
    deadline = time.monotonic() + _RUN_SECONDS
    while not (state_dir / SENTINEL).exists():
        if time.monotonic() > deadline:
            raise AssertionError("the step did not start within the time limit")
        time.sleep(0.05)


def _continue(run_id: str) -> None:
    from tz_ps_workflow import get_workflow_run

    run = get_workflow_run(run_id)

    async def wait() -> None:
        await run

    asyncio.run(asyncio.wait_for(wait(), timeout=_RUN_SECONDS))


_HOLD_THE_STEP_BY_MODE = {"start": _start, "stop-cleanly": _stop_cleanly}


if __name__ == "__main__":
    if sys.argv[1] == "continue":
        _continue(sys.argv[3])
    else:
        os.environ[HOLD_VARIABLE] = "1"
        # A mode this mapping does not name raises KeyError, rather than holding a step.
        _HOLD_THE_STEP_BY_MODE[sys.argv[1]](Path(sys.argv[2]))
