from __future__ import annotations

import logging

from tz_ps_workflow_supply.errors import (
    ConsumerExistsError,
    ConsumerNotFoundError,
    DuplicateNodeComponentError,
    NoContractedGeneratorError,
    NodeComponentNotFoundError,
    SupplyError,
    TimeVaryingCostError,
    UnreportablePremiumError,
)

logging.getLogger(__name__).addHandler(logging.NullHandler())

# The steps and `Technology` are not re-exported here. A generated module imports a name
# from the shortest module that holds it (`_modules.find_public_module`), and the parser
# admits only a module that a `tz_ps_workflow.steps` entry point announces, which is
# `tz_ps_workflow_supply.steps` and not this root. `tz_ps_workflow` keeps its own steps out
# of its root for the same reason.
__all__ = [
    "ConsumerExistsError",
    "ConsumerNotFoundError",
    "SupplyError",
    "DuplicateNodeComponentError",
    "NoContractedGeneratorError",
    "NodeComponentNotFoundError",
    "TimeVaryingCostError",
    "UnreportablePremiumError",
]
