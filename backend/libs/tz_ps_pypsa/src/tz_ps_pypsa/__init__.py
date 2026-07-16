from typing import Any

from tz_ps_dw_models import NetworkModel
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import create_component


def import_pypsa_network(pypsa_network: Any) -> NetworkModel:
    """Import a PyPSA Network into the canonical NetworkModel.

    Imports tz_ps_pypsa.statics (and therefore pandas) lazily, so importing
    tz_ps_pypsa itself stays cheap for callers that only need model/registry
    registration.
    """
    from tz_ps_pypsa.statics import PyPSAMethods

    return PyPSAMethods.import_pypsa_network(pypsa_network)


Framework.register(FRAMEWORK_NAME, create_component)

__all__ = ["FRAMEWORK_NAME", "import_pypsa_network"]
