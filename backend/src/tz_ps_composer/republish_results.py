"""Ask every run whose storage failed to publish its results again.

Here rather than in tz_ps_durable_runner because it reads config and starts the runner,
and that package sits below the composer: it may not import it.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import republish_failed_stores

from tz_ps_composer.dependencies import build_run_store, get_config, get_runner


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    # The runner first: forking a workflow needs the durable runtime launched, and
    # starting it is also what recovers whatever the last process left behind.
    get_runner()
    republished = republish_failed_stores(build_run_store(get_config(StorageConfig)))
    if not republished:
        print("no run is waiting to publish its results")
        return
    print(f"asked {len(republished)} run(s) to publish again, without solving again:")
    for each in republished:
        print(f"  job {each.job_id} -> workflow {each.workflow_id}")


if __name__ == "__main__":
    main()
