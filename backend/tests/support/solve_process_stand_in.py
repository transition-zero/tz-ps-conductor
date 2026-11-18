"""The stand-in prepared solves the cancel tests start in place of the real solve.

``endless`` beats until its process ends, so a heartbeat file that stops growing shows
that the process is gone; ``transient`` fails each attempt with a transient error.
"""

from __future__ import annotations

import dataclasses
from collections.abc import Callable

from tz_ps_datawarehouse import StorageConfig
from tz_ps_runner import PreparedSolveFactory, SolveProcessSettings
from tz_ps_testing.solve_process_stand_ins import (
    ATTEMPTS,
    HEARTBEATS,
    build_endless_solve_under_the_storage_root,
    build_failing_solve_under_the_storage_root,
)

from tz_ps_conductor import dependencies

__all__ = ["ATTEMPTS", "HEARTBEATS", "build_stand_in_settings_builder"]

_FACTORY_BY_MODE: dict[str, PreparedSolveFactory] = {
    "endless": build_endless_solve_under_the_storage_root,
    "transient": build_failing_solve_under_the_storage_root,
}


def build_stand_in_settings_builder(
    mode: str,
) -> Callable[[StorageConfig], SolveProcessSettings]:
    build_real_settings = dependencies.build_solve_process_settings

    def build_stand_in_settings(storage: StorageConfig) -> SolveProcessSettings:
        return dataclasses.replace(
            build_real_settings(storage), build_prepared_solve=_FACTORY_BY_MODE[mode]
        )

    return build_stand_in_settings
