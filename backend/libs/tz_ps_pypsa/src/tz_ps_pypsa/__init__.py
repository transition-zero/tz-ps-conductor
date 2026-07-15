from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework
from tz_ps_runner import register_backend

from tz_ps_pypsa.models import Component
from tz_ps_pypsa.solving import LocalPyPSABackend

FRAMEWORK_NAME = "PyPSA"
_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))

# Register the solver backend as an import-time side-effect, mirroring the
# Framework registration above: importing this package makes PyPSA solvable with
# zero wiring from the caller. If import ordering or explicitness becomes a pain,
# a configure() composition root the composer calls once may be preferable.
register_backend(FRAMEWORK_NAME, LocalPyPSABackend())
