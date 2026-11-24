from pytest_bdd import scenarios

# Must be a star-import: it is what carries each step's generated fixture into this
# module. A plain `import` runs the steps module but binds nothing, and every scenario
# then fails with StepDefinitionNotFoundError. See the BDD acceptance tests section of
# backend/CLAUDE.md for the full convention.
from tests.steps.api_contract_conformance import *  # noqa: F401, F403
from tests.steps.api_lifecycle import *  # noqa: F401, F403
from tests.steps.api_problem_documents import *  # noqa: F401, F403
from tests.steps.app_version import *  # noqa: F401, F403
from tests.steps.calliope_components import *  # noqa: F401, F403
from tests.steps.calliope_constraints import *  # noqa: F401, F403
from tests.steps.calliope_file_import import *  # noqa: F401, F403
from tests.steps.calliope_measures import *  # noqa: F401, F403
from tests.steps.calliope_solve import *  # noqa: F401, F403
from tests.steps.calliope_validation import *  # noqa: F401, F403
from tests.steps.capabilities import *  # noqa: F401, F403
from tests.steps.commitment_cost_series import *  # noqa: F401, F403
from tests.steps.component_batches import *  # noqa: F401, F403
from tests.steps.component_deletes import *  # noqa: F401, F403
from tests.steps.component_items import *  # noqa: F401, F403
from tests.steps.component_list_revalidation import *  # noqa: F401, F403
from tests.steps.component_listings import *  # noqa: F401, F403
from tests.steps.component_outputs import *  # noqa: F401, F403
from tests.steps.component_reads_without_series import *  # noqa: F401, F403
from tests.steps.component_references import *  # noqa: F401, F403
from tests.steps.component_writes_without_series import *  # noqa: F401, F403
from tests.steps.constraint_vocabulary import *  # noqa: F401, F403
from tests.steps.cors import *  # noqa: F401, F403
from tests.steps.demo_data_seed import *  # noqa: F401, F403
from tests.steps.derived_value_check import *  # noqa: F401, F403
from tests.steps.derived_value_results import *  # noqa: F401, F403
from tests.steps.framework_description import *  # noqa: F401, F403
from tests.steps.framework_hook import *  # noqa: F401, F403
from tests.steps.framework_measures import *  # noqa: F401, F403
from tests.steps.framework_vocabulary import *  # noqa: F401, F403
from tests.steps.frameworks_methods import *  # noqa: F401, F403

# Serves main's network_search_and_sort.feature until #2383 converts it and removes this.
from tests.steps.main_bridge import *  # noqa: F401, F403
from tests.steps.method_preconditions import *  # noqa: F401, F403
from tests.steps.netcdf_file_import import *  # noqa: F401, F403
from tests.steps.network_building import *  # noqa: F401, F403
from tests.steps.network_component_counts import *  # noqa: F401, F403
from tests.steps.network_constraints import *  # noqa: F401, F403
from tests.steps.network_derived_values import *  # noqa: F401, F403
from tests.steps.network_descriptions import *  # noqa: F401, F403
from tests.steps.network_file_export_cancellations import *  # noqa: F401, F403
from tests.steps.network_file_exports import *  # noqa: F401, F403
from tests.steps.network_file_uploads import *  # noqa: F401, F403
from tests.steps.network_import_cancellations import *  # noqa: F401, F403
from tests.steps.network_results_run import *  # noqa: F401, F403
from tests.steps.network_results_without_series import *  # noqa: F401, F403
from tests.steps.network_timestep_slices import *  # noqa: F401, F403
from tests.steps.network_timesteps import *  # noqa: F401, F403
from tests.steps.network_validation import *  # noqa: F401, F403
from tests.steps.network_version_comparisons import *  # noqa: F401, F403
from tests.steps.network_version_restores import *  # noqa: F401, F403
from tests.steps.network_versions import *  # noqa: F401, F403
from tests.steps.output_series_reads import *  # noqa: F401, F403
from tests.steps.pypsa_constraint_check import *  # noqa: F401, F403
from tests.steps.pypsa_constraint_solve import *  # noqa: F401, F403
from tests.steps.pypsa_fix_methods import *  # noqa: F401, F403
from tests.steps.pypsa_power_flow import *  # noqa: F401, F403
from tests.steps.pypsa_time_series import *  # noqa: F401, F403
from tests.steps.response_compression import *  # noqa: F401, F403
from tests.steps.run_cancellations import *  # noqa: F401, F403
from tests.steps.run_comparisons import *  # noqa: F401, F403
from tests.steps.run_details import *  # noqa: F401, F403
from tests.steps.run_listings import *  # noqa: F401, F403
from tests.steps.run_logs import *  # noqa: F401, F403
from tests.steps.run_measures import *  # noqa: F401, F403
from tests.steps.run_submission import *  # noqa: F401, F403
from tests.steps.runs_that_change_inputs import *  # noqa: F401, F403
from tests.steps.series_csv import *  # noqa: F401, F403
from tests.steps.series_index import *  # noqa: F401, F403
from tests.steps.series_items import *  # noqa: F401, F403
from tests.steps.series_patch import *  # noqa: F401, F403
from tests.steps.series_reads import *  # noqa: F401, F403
from tests.steps.series_values import *  # noqa: F401, F403
from tests.steps.solve_options import *  # noqa: F401, F403
from tests.steps.solve_processes import *  # noqa: F401, F403
from tests.steps.storage_root_move import *  # noqa: F401, F403
from tests.steps.telemetry_setup import *  # noqa: F401, F403
from tests.steps.unregistered_frameworks import *  # noqa: F401, F403
from tests.steps.update_check import *  # noqa: F401, F403
from tests.steps.workflow_constraints import *  # noqa: F401, F403
from tests.steps.workflow_network_variables import *  # noqa: F401, F403
from tests.steps.workflow_run_graph import *  # noqa: F401, F403
from tests.steps.workflow_run_reads import *  # noqa: F401, F403
from tests.steps.workflow_runs import *  # noqa: F401, F403

scenarios("features")
