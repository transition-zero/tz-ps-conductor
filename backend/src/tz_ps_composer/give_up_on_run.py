"""Give up on a run whose results were never stored, and delete what it left behind.

Nothing deletes a handover for being old: one a fixed bug could still publish must not
disappear on a timer. This is the deliberate act that says a run is not worth publishing.
"""

from __future__ import annotations

import argparse
import logging

from tz_ps_datawarehouse import RunNotFoundError, StorageConfig
from tz_ps_models import RunId

from tz_ps_composer.dependencies import build_run_store, get_config
from tz_ps_composer.durability import handover_space


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    run_id = RunId(_parsed_run_id())
    storage = get_config(StorageConfig)
    runs = build_run_store(storage)
    try:
        attempts = runs.list_jobs(run_id)
    except RunNotFoundError:
        print(f"no run {run_id}")
        return
    space = handover_space(storage)
    for attempt in attempts:
        space.discard(attempt.job_id)
    print(f"deleted what run {run_id} left behind, across {len(attempts)} attempt(s)")


def _parsed_run_id() -> str:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", help="the run to give up on")
    return str(parser.parse_args().run_id)


if __name__ == "__main__":
    main()
