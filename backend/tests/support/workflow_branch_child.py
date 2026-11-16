"""Child process for the branch recovery test: run a workflow with four branches, one at a
time, and block in the last branch, so the parent can kill this process there.

Run: python workflow_branch_child.py <state_dir>

Each step appends one line to the tally, so the parent reads which steps ran in which
process. The branch steps live in `tz_ps_testing`, because a generated module imports each
step by name.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from tz_ps_testing.workflow_runs import RUN_PROJECT, create_run_project
from tz_ps_testing.workflow_steps import run_until_released, start_at_zero, tally_price
from tz_ps_workflow import BranchBody, BranchStart, BranchValue, Var, Workflow

RUN_ID = "run_id.txt"
TALLY = "tally.log"
SENTINEL = "blocking.sentinel"
RELEASE = "release.sentinel"

PRICES = (80.0, 120.0, 160.0, 200.0)

BLOCKED_PRICE = PRICES[-1]

_BLOCK_SECONDS = 600


def build_price_sweep() -> Workflow:
    """One branch at a time, so the branch that blocks is the last to run."""
    body = (
        BranchBody()
        .add_step(
            "tally",
            tally_price,
            BranchStart(),
            price=BranchValue("price"),
            path=Var("tally"),
        )
        .add_step(
            "block",
            run_until_released,
            price=BranchValue("price"),
            path=Var("tally"),
            sentinel=Var("sentinel"),
            release=Var("release"),
            blocked_price=Var("blocked_price"),
            seconds=Var("seconds"),
        )
    )
    return (
        Workflow("price-sweep")
        .add_variable("tally", str)
        .add_variable("sentinel", str)
        .add_variable("release", str)
        .add_variable("blocked_price", float)
        .add_variable("seconds", float)
        .add_step("load", start_at_zero)
        .add_branches("sweep", over={"price": PRICES}, max_parallel=1, body=body)
    )


def build_values(state_dir: Path, *, seconds: float) -> dict[str, object]:
    return {
        "tally": str(state_dir / TALLY),
        "sentinel": str(state_dir / SENTINEL),
        "release": str(state_dir / RELEASE),
        "blocked_price": BLOCKED_PRICE,
        "seconds": seconds,
    }


def publish_the_run_id(state_dir: Path, run_id: str) -> None:
    """A rename is atomic, so the parent never reads a RUN_ID that holds part of an id."""
    partial = state_dir / f"{RUN_ID}.partial"
    partial.write_text(run_id, encoding="utf-8")
    partial.replace(state_dir / RUN_ID)


def main(state_dir: Path) -> None:
    create_run_project()
    values = build_values(state_dir, seconds=_BLOCK_SECONDS)
    run = build_price_sweep().run(project=RUN_PROJECT, **values)  # type: ignore[arg-type]
    publish_the_run_id(state_dir, run.run_id)
    time.sleep(_BLOCK_SECONDS)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
