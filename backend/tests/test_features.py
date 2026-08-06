"""Executable BDD entry point: one pytest test per scenario under tests/features/.

Each steps module must be star-imported, never plain-imported. The @given/@when/@then
decorators register a step by injecting a generated `pytestbdd_stepdef_*` fixture into
the steps module's own globals, and only `import *` carries those names through to
this module, where pytest-bdd looks them up. A plain `import` runs the module and
binds nothing, so every scenario fails with StepDefinitionNotFoundError.
"""

from pytest_bdd import scenarios

from tests.steps.pypsa_time_series import *  # noqa: F401, F403

scenarios("features")
