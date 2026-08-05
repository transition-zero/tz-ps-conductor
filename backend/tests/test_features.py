"""Executable BDD entry point: one pytest test per scenario under tests/features/.

pytest-bdd only resolves a step when its step function is a named attribute of
this module, so each steps module is star-imported - a plain `import` runs the
module but hides its steps, and every scenario would fail as
StepDefinitionNotFoundError. Step functions therefore must not start with `_`
(that would exclude them from `import *`). A new .feature runs automatically;
an unbound step fails the build loudly.
"""

from pytest_bdd import scenarios

from tests.steps.pypsa_time_series import *  # noqa: F401, F403

scenarios("features")
