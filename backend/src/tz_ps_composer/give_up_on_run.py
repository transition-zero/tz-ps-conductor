"""Give up on a run whose results were never stored, and delete what it left behind.

WARNING: this deletes the parquet the solve wrote. The run can never publish its results
after this, only solve again.
"""

from __future__ import annotations

import argparse
import logging

from tz_ps_datawarehouse import RunNotFoundError, RunStore, StorageConfig
from tz_ps_models import FailureReason, Job, Outcome

from tz_ps_composer.dependencies import build_run_store, get_config
from tz_ps_composer.durability import handover_space


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", help="the run to give up on")
    run_id = str(parser.parse_args().run_id)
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
        _take_out_of_the_republish_set(runs, attempt)
    print(f"deleted what run {run_id} left behind, across {len(attempts)} attempt(s)")


def _take_out_of_the_republish_set(runs: RunStore, attempt: Job) -> None:
    """``republish_failed_stores`` selects on STORAGE_ERROR alone, so an attempt left
    reading that way is forked again on the next run - against parquet that is gone."""
    if attempt.outcome is None or attempt.outcome.failure_reason is not FailureReason.STORAGE_ERROR:
        return
    runs.record_outcome(
        attempt.job_id,
        Outcome.failure(
            FailureReason.UNKNOWN,
            detail=f"given up on: the handover of job {attempt.job_id} was deleted",
        ),
    )


if __name__ == "__main__":
    main()
