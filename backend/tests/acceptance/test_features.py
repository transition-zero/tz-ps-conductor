from pytest_bdd import scenarios

# Must be a star-import: it is what carries each step's generated fixture into this
# module. A plain `import` runs the steps module but binds nothing.
from tests.acceptance.steps.calliope_components import *  # noqa: F401, F403
from tests.acceptance.steps.calliope_constraints import *  # noqa: F401, F403
from tests.acceptance.steps.calliope_file_imports import *  # noqa: F401, F403
from tests.acceptance.steps.capabilities import *  # noqa: F401, F403
from tests.acceptance.steps.component_change_sets import *  # noqa: F401, F403
from tests.acceptance.steps.component_handles import *  # noqa: F401, F403
from tests.acceptance.steps.component_negative_capacities import *  # noqa: F401, F403
from tests.acceptance.steps.component_references import *  # noqa: F401, F403
from tests.acceptance.steps.component_referrers import *  # noqa: F401, F403
from tests.acceptance.steps.component_removals import *  # noqa: F401, F403
from tests.acceptance.steps.component_renames import *  # noqa: F401, F403
from tests.acceptance.steps.component_write_requirements import *  # noqa: F401, F403
from tests.acceptance.steps.constraint_checks import *  # noqa: F401, F403
from tests.acceptance.steps.constraint_vocabulary import *  # noqa: F401, F403
from tests.acceptance.steps.derived_value_results import *  # noqa: F401, F403
from tests.acceptance.steps.expression_previews import *  # noqa: F401, F403
from tests.acceptance.steps.framework_descriptions import *  # noqa: F401, F403
from tests.acceptance.steps.framework_measures import *  # noqa: F401, F403
from tests.acceptance.steps.last_updated import *  # noqa: F401, F403
from tests.acceptance.steps.method_preconditions import *  # noqa: F401, F403
from tests.acceptance.steps.multi_port_components import *  # noqa: F401, F403
from tests.acceptance.steps.network_building import *  # noqa: F401, F403
from tests.acceptance.steps.network_component_counts import *  # noqa: F401, F403
from tests.acceptance.steps.network_constraints import *  # noqa: F401, F403
from tests.acceptance.steps.network_copies import *  # noqa: F401, F403
from tests.acceptance.steps.network_derived_values import *  # noqa: F401, F403
from tests.acceptance.steps.network_descriptions import *  # noqa: F401, F403
from tests.acceptance.steps.network_file_imports import *  # noqa: F401, F403
from tests.acceptance.steps.network_renames import *  # noqa: F401, F403
from tests.acceptance.steps.network_results_run import *  # noqa: F401, F403
from tests.acceptance.steps.network_timestep_slices import *  # noqa: F401, F403
from tests.acceptance.steps.network_timesteps import *  # noqa: F401, F403
from tests.acceptance.steps.network_validation import *  # noqa: F401, F403
from tests.acceptance.steps.network_version_comparisons import *  # noqa: F401, F403
from tests.acceptance.steps.network_version_restores import *  # noqa: F401, F403
from tests.acceptance.steps.network_versions import *  # noqa: F401, F403
from tests.acceptance.steps.output_series_reads import *  # noqa: F401, F403
from tests.acceptance.steps.piecewise_curves import *  # noqa: F401, F403
from tests.acceptance.steps.pypsa_snapshot_weighting_import import *  # noqa: F401, F403
from tests.acceptance.steps.pypsa_weighted_solve import *  # noqa: F401, F403
from tests.acceptance.steps.run_cancellations import *  # noqa: F401, F403
from tests.acceptance.steps.run_details import *  # noqa: F401, F403
from tests.acceptance.steps.run_idempotency import *  # noqa: F401, F403
from tests.acceptance.steps.run_logs import *  # noqa: F401, F403
from tests.acceptance.steps.run_measures import *  # noqa: F401, F403
from tests.acceptance.steps.run_methods import *  # noqa: F401, F403
from tests.acceptance.steps.run_submission import *  # noqa: F401, F403
from tests.acceptance.steps.series_changes import *  # noqa: F401, F403
from tests.acceptance.steps.series_lists import *  # noqa: F401, F403
from tests.acceptance.steps.series_reads import *  # noqa: F401, F403
from tests.acceptance.steps.series_sheets import *  # noqa: F401, F403
from tests.acceptance.steps.single_series_reads import *  # noqa: F401, F403
from tests.acceptance.steps.snapshot_weightings import *  # noqa: F401, F403
from tests.acceptance.steps.solve_options import *  # noqa: F401, F403
from tests.acceptance.steps.solve_processes import *  # noqa: F401, F403
from tests.acceptance.steps.time_series_values import *  # noqa: F401, F403
from tests.acceptance.steps.typed_component_access import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_custom_constraints import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_derived_values import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_reductions import *  # noqa: F401, F403
from tests.acceptance.steps.weighted_run_measures import *  # noqa: F401, F403
from tests.acceptance.steps.workflow_runs import *  # noqa: F401, F403

scenarios("features")
