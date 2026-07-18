from typing import Any

from tz_ps_dw_models import ComponentModel, NetworkModel
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import create_component


class PyPSAFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        return create_component(data)

    def import_network(self, network: Any) -> NetworkModel:
        """Import a PyPSA Network into the canonical NetworkModel.

        Imports tz_ps_pypsa.statics (and therefore pandas) lazily, so importing
        tz_ps_pypsa itself stays cheap for callers that only need model/registry
        registration.
        """
        from tz_ps_pypsa.statics import PyPSAMethods

        return PyPSAMethods.import_pypsa_network(network)


Framework.register(PyPSAFramework())

__all__ = ["FRAMEWORK_NAME"]
