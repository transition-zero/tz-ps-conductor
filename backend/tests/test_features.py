from pytest_bdd import scenarios

# Runs only the old-style features main added after this stack converted the rest. Delete
# this module, tests/features/ and tests/steps/ once those features are converted.
#
# Must be a star-import: it is what carries each step's generated fixture into this
# module. A plain `import` runs the steps module but binds nothing, and every scenario
# then fails with StepDefinitionNotFoundError.
from tests.steps.api_lifecycle import *  # noqa: F401, F403
from tests.steps.demo_data_seed import *  # noqa: F401, F403
from tests.steps.environment_variables import *  # noqa: F401, F403
from tests.steps.main_bridge import *  # noqa: F401, F403
from tests.steps.storage_root_move import *  # noqa: F401, F403
from tests.steps.workflow_constraints import *  # noqa: F401, F403
from tests.steps.workflow_network_variables import *  # noqa: F401, F403

scenarios("features")
