"""ProjectWarehouse logic shared by both adapters: the existing-project check
``list_networks`` and ``list_network_records`` need before delegating.
"""

from __future__ import annotations

import logging
from collections.abc import Callable

from tz_ps_models import ProjectModel

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._paths import project_name
from tz_ps_datawarehouse.errors import ProjectNotFoundError


def require_existing_project(
    exists: Callable[[str], bool], project: str | ProjectModel, *, log: logging.Logger
) -> str:
    name = project_name(project)
    if not exists(name):
        log_and_raise(log, ProjectNotFoundError(name))
    return name
