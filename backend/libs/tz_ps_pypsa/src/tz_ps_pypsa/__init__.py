"""The PyPSA framework package: models + registry, and nothing heavier.

This is a *pure* framework package. It defines the typed PyPSA component models
and registers the PyPSA framework with dw_models, so any service can build and
validate PyPSA-shaped networks by installing it alone — no runner dependency, no
solver, and no ``pypsa`` runtime.

Solving is a separate, optional concern: a solver (e.g. the in-process
``tz_ps_pypsa_local``, or a framework-agnostic remote solver) is its own
installable package that implements the runner's ``Solver`` port. A
deployment that fires solves at a cloud service need not install any local PyPSA
code at all.
"""

from pydantic import TypeAdapter
from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa.models import Component

FRAMEWORK_NAME = "PyPSA"
_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)

Framework.register(FRAMEWORK_NAME, lambda d: _COMPONENT_ADAPTER.validate_python(d))
