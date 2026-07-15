from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa.models import Component

FRAMEWORK_NAME = "PyPSA"
_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))
