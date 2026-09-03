"""Run the git-to-NON_VERSIONED conversion against the configured storage root.

Here rather than in tz_ps_datawarehouse because it reads config, and the storage
package sits below the composer: it may not import it.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.conversion import convert_to_non_versioned

from tz_ps_composer.dependencies import get_config


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    storage = get_config(StorageConfig)
    root = storage.resolved_root_path()
    report = convert_to_non_versioned(
        root, storage.max_inline_series_length, storage.duckdb_limits()
    )
    print(
        f"converted {report.projects} project(s) and {report.networks} network(s) under {root}\n"
        f"{report.dropped_versions} version(s) stay in git and are not readable "
        f"on NON_VERSIONED\n"
        f"set storage.warehouse_kind to NON_VERSIONED to read what this wrote"
    )


if __name__ == "__main__":
    main()
