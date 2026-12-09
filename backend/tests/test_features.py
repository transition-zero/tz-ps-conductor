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
from tests.steps.component_batch_constraints import *  # noqa: F401, F403
from tests.steps.component_batches import *  # noqa: F401, F403
from tests.steps.component_batches_with_series import *  # noqa: F401, F403
from tests.steps.component_columns_and_series_aggregates import *  # noqa: F401, F403
from tests.steps.component_deletes import *  # noqa: F401, F403
from tests.steps.component_handle import *  # noqa: F401, F403
from tests.steps.component_items import *  # noqa: F401, F403
from tests.steps.component_list_revalidation import *  # noqa: F401, F403
from tests.steps.component_listings import *  # noqa: F401, F403
from tests.steps.component_outputs import *  # noqa: F401, F403
from tests.steps.component_reads_without_series import *  # noqa: F401, F403
from tests.steps.component_references import *  # noqa: F401, F403
from tests.steps.component_referrers import *  # noqa: F401, F403
from tests.steps.component_write_requirements import *  # noqa: F401, F403
from tests.steps.component_writes_without_series import *  # noqa: F401, F403
from tests.steps.constraint_vocabulary import *  # noqa: F401, F403
from tests.steps.cors import *  # noqa: F401, F403
from tests.steps.demo_data_seed import *  # noqa: F401, F403
from tests.steps.derived_value_check import *  # noqa: F401, F403
from tests.steps.derived_value_results import *  # noqa: F401, F403
from tests.steps.draft_expression_checks import *  # noqa: F401, F403
from tests.steps.framework_description import *  # noqa: F401, F403
from tests.steps.framework_hook import *  # noqa: F401, F403
from tests.steps.framework_measures import *  # noqa: F401, F403
from tests.steps.framework_vocabulary import *  # noqa: F401, F403
from tests.steps.frameworks_methods import *  # noqa: F401, F403
from tests.steps.last_updated import *  # noqa: F401, F403
from tests.steps.mcp_server import *  # noqa: F401, F403
from tests.steps.method_preconditions import *  # noqa: F401, F403
from tests.steps.multi_port_components import *  # noqa: F401, F403
from tests.steps.netcdf_file_import import *  # noqa: F401, F403
from tests.steps.network_building import *  # noqa: F401, F403
from tests.steps.network_component_counts import *  # noqa: F401, F403
from tests.steps.network_constraints import *  # noqa: F401, F403
from tests.steps.network_copies import *  # noqa: F401, F403
from tests.steps.network_derived_values import *  # noqa: F401, F403
from tests.steps.network_descriptions import *  # noqa: F401, F403
from tests.steps.network_file_export_cancellations import *  # noqa: F401, F403
from tests.steps.network_file_exports import *  # noqa: F401, F403
from tests.steps.network_file_uploads import *  # noqa: F401, F403
from tests.steps.network_import_cancellations import *  # noqa: F401, F403
from tests.steps.network_renames import *  # noqa: F401, F403
from tests.steps.network_results_run import *  # noqa: F401, F403
from tests.steps.network_results_without_series import *  # noqa: F401, F403
from tests.steps.network_timestep_slices import *  # noqa: F401, F403
from tests.steps.network_timesteps import *  # noqa: F401, F403
from tests.steps.network_validation import *  # noqa: F401, F403
from tests.steps.network_version_comparisons import *  # noqa: F401, F403
from tests.steps.network_version_restores import *  # noqa: F401, F403
from tests.steps.network_versions import *  # noqa: F401, F403
from tests.steps.output_series_reads import *  # noqa: F401, F403
from tests.steps.piecewise_curves import *  # noqa: F401, F403
from tests.steps.pypsa_constraint_check import *  # noqa: F401, F403
from tests.steps.pypsa_constraint_solve import *  # noqa: F401, F403
from tests.steps.pypsa_fix_methods import *  # noqa: F401, F403
from tests.steps.pypsa_power_flow import *  # noqa: F401, F403
from tests.steps.pypsa_time_series import *  # noqa: F401, F403
from tests.steps.response_compression import *  # noqa: F401, F403
from tests.steps.run_cancellations import *  # noqa: F401, F403
from tests.steps.run_comparisons import *  # noqa: F401, F403
from tests.steps.run_details import *  # noqa: F401, F403
from tests.steps.run_history import *  # noqa: F401, F403
from tests.steps.run_listings import *  # noqa: F401, F403
from tests.steps.run_logs import *  # noqa: F401, F403
from tests.steps.run_measures import *  # noqa: F401, F403
from tests.steps.run_submission import *  # noqa: F401, F403
from tests.steps.runs_that_change_inputs import *  # noqa: F401, F403
from tests.steps.series_csv import *  # noqa: F401, F403
from tests.steps.series_index import *  # noqa: F401, F403
from tests.steps.series_items import *  # noqa: F401, F403
from tests.steps.series_patch import *  # noqa: F401, F403
from tests.steps.series_read_revalidation import *  # noqa: F401, F403
from tests.steps.series_reads import *  # noqa: F401, F403
from tests.steps.series_values import *  # noqa: F401, F403
from tests.steps.solve_options import *  # noqa: F401, F403
from tests.steps.solve_processes import *  # noqa: F401, F403
from tests.steps.stored_workflows import *  # noqa: F401, F403
from tests.steps.telemetry_setup import *  # noqa: F401, F403
from tests.steps.typed_component_access import *  # noqa: F401, F403
from tests.steps.unregistered_frameworks import *  # noqa: F401, F403
from tests.steps.update_check import *  # noqa: F401, F403
from tests.steps.workflow_branches import *  # noqa: F401, F403
from tests.steps.workflow_calculate import *  # noqa: F401, F403  # noqa: F401, F403
from tests.steps.workflow_code_copies import *  # noqa: F401, F403
from tests.steps.workflow_constraints import *  # noqa: F401, F403
from tests.steps.workflow_loop_tests import *  # noqa: F401, F403  # noqa: F401, F403
from tests.steps.workflow_network_variables import *  # noqa: F401, F403  # noqa: F401, F403
from tests.steps.workflow_run_from import *  # noqa: F401, F403
from tests.steps.workflow_run_graph import *  # noqa: F401, F403
from tests.steps.workflow_run_reads import *  # noqa: F401, F403
from tests.steps.workflow_runs import *  # noqa: F401, F403
from tests.steps.workflow_runs_over_http import *  # noqa: F401, F403  # noqa: F401, F403
from tests.steps.workflow_step_list import *  # noqa: F401, F403
from tests.steps.workflow_step_previews_and_saves import *  # noqa: F401, F403  # noqa: F401, F403
from tests.steps.workflow_ten_years_in_the_service import *  # noqa: F401, F403
from tests.steps.write_preconditions import *  # noqa: F401, F403

scenarios("features")
