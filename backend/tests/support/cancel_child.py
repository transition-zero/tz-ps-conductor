"""Child process for the test that cancels, from another process, a solve this process
started: submit a solve whose process runs until it is stopped, then await the run.

Run, from ``backend``: python -m tests.support.cancel_child <state_dir>

The config comes from ``TZ_PS_COMPOSER_CONFIG``, which the test sets. The run's id goes to
``RUN_ID`` once it is submitted, and its status to ``STATUS`` once awaiting it returns.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
import tz_ps_pypsa
from tz_ps_runner import SolveRun

from tests.support.solve_process_stand_in import build_stand_in_settings_builder
from tz_ps_composer import dependencies
from tz_ps_composer.network import Network

RUN_ID = "run_id.txt"
STATUS = "status.txt"


async def _await(run: SolveRun) -> None:
    await run


def main(state_dir: Path) -> None:
    build_stand_in_settings = build_stand_in_settings_builder("endless")
    pytest.MonkeyPatch().setattr(
        dependencies, "build_solve_process_settings", build_stand_in_settings
    )
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="cancel-me")
    network.add_component("Bus", "zone_1")
    run = network.solve()
    (state_dir / RUN_ID).write_text(run.run_id)
    asyncio.run(_await(run))
    (state_dir / STATUS).write_text(run.get_status().value)
    dependencies.stop_runner()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
