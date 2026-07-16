"""The PyPSA framework package: typed component models + framework registration.

Pure — no runner dependency, no solver, no ``pypsa`` runtime — so any service can
build and validate PyPSA networks by installing it alone. Solving is a separate,
optional concern handled by a solver plugin (e.g. ``tz_ps_solver_pypsa``).
"""

from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa.models import Component

FRAMEWORK_NAME = "PyPSA"
_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))
