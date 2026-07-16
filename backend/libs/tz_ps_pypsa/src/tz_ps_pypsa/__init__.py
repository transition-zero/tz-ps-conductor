from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa.models import Component
from tz_ps_pypsa.statics import PyPSAMethods

_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

FRAMEWORK_NAME = PyPSAMethods.FRAMEWORK_NAME

import_pypsa_network = PyPSAMethods.import_pypsa_network

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))
