from pytest_bdd import scenarios

# Must be a star-import: it is what carries each step's generated fixture into this
# module. A plain `import` runs the steps module but binds nothing.
from tests.acceptance.steps.component_renames import *  # noqa: F401, F403
from tests.acceptance.steps.pypsa_snapshot_weighting_import import *  # noqa: F401, F403
from tests.acceptance.steps.pypsa_weighted_solve import *  # noqa: F401, F403
from tests.acceptance.steps.run_submission import *  # noqa: F401, F403
from tests.acceptance.steps.snapshot_weightings import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_custom_constraints import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_derived_values import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_reductions import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_run_measures import *  # noqa: F401, F403

scenarios("features")
