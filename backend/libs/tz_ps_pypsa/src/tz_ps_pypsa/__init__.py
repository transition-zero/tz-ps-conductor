from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework
from tz_ps_runner import register_backend

from tz_ps_pypsa.local_solve import LocalPyPSABackend
from tz_ps_pypsa.models import Component

FRAMEWORK_NAME = "PyPSA"
_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))

# This registers the PyPSA solve implementation at import time without
# whoever is using this library having to do anything.
# However, a wire/config method that needs to be explicitly called
# to do this may make more sense.
register_backend(FRAMEWORK_NAME, LocalPyPSABackend())
