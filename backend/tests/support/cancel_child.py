"""Child process for the test that cancels, from another process, a solve this process
started: submit a solve whose process runs until it is stopped, then await the run.

Run: python cancel_child.py <state_dir>

The config comes from ``TZ_PS_COMPOSER_CONFIG``, which the test sets. The run's id goes to
``RUN_ID`` once it is submitted, and its status to ``STATUS`` once awaiting it returns.
"""

from __future__ import annotations

import asyncio
import dataclasses
import sys
from pathlib import Path

import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_runner import SolveProcessSettings, SolveRun
from tz_ps_testing.solve_process_stand_ins import beat_under_the_storage_root

from tz_ps_composer import dependencies
from tz_ps_composer.network import Network

RUN_ID = "run_id.txt"
STATUS = "status.txt"


_build_real_settings = dependencies.build_solve_process_settings


def _build_stand_in_settings(storage: StorageConfig) -> SolveProcessSettings:
    settings = _build_real_settings(storage)
    return dataclasses.replace(settings, target=beat_under_the_storage_root)


async def _await(run: SolveRun) -> None:
    await run


def main(state_dir: Path) -> None:
    dependencies.build_solve_process_settings = _build_stand_in_settings
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="cancel-me")
    network.add_component("Bus", "zone_1")
    run = network.solve()
    (state_dir / RUN_ID).write_text(run.run_id)
    asyncio.run(_await(run))
    (state_dir / STATUS).write_text(run.get_status().value)
    dependencies.stop_runner()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
