# Bound to tests/steps/mcp_server.py and run by tests/test_features.py.
#
# An AI client reaches Conductor's MCP server through the MCP SDK's in-memory client, so
# these scenarios exercise the tools and not the transport. The API they read and solve
# through runs in the same process, on the same storage.

Feature: Reading and building networks through the MCP server

  Scenario: An AI client finds every tool, and the read tools change nothing
    When an MCP client lists the tools
    Then the MCP tools are "add_components, cancel_run, cancel_workflow_run, check_workflow, compare_versions, copy_component_values, copy_network, copy_workflow, create_network, create_project, create_workflow, edit_workflow, export_results, get_export, get_import, get_network, get_results_summary, get_run, get_workflow, get_workflow_run, import_network_file, list_components, list_networks, list_projects, list_runs, list_versions, list_workflow_run_steps, list_workflow_runs, list_workflow_versions, list_workflows, read_constraint_cells, read_output_series, read_workflow_step_output, remove_components, rename_workflow, restore_version, restore_workflow_version, run_workflow, save_workflow, set_timesteps, show_chart, slice_timesteps, solve_network, summarise_series, update_components, update_constraints, write_series"
    And the MCP tools "check_workflow, compare_versions, get_import, get_network, get_results_summary, get_run, get_workflow, get_workflow_run, list_components, list_networks, list_projects, list_runs, list_versions, list_workflow_run_steps, list_workflow_runs, list_workflow_versions, list_workflows, read_constraint_cells, read_output_series, read_workflow_step_output, show_chart, summarise_series" are read-only and publish their output shape

  Scenario: An AI client lists the projects a modeller keeps
    Given the MCP storage holds project "gb" with network "zonal"
    And the MCP storage holds project "fr" with no network
    When an MCP client calls "list_projects"
    Then the MCP answer lists projects "fr, gb"
    And the MCP answer says project "gb" holds 1 network

  Scenario: An AI client reads one network
    Given the MCP storage holds project "gb" with network "zonal"
    When an MCP client calls "get_network" for network "zonal" of "gb"
    Then the MCP answer names network "zonal" of project "gb"

  Scenario: A network an AI client builds is read and solved through the API
    Given a running API against an empty warehouse
    When an MCP client builds the three-node network "grid" in project "aus"
    Then the API reads network "grid" of "aus" with 13 components
    And a solve of network "grid" of "aus" through the API succeeds

  Scenario: An AI client imports a network file from the import folder
    Given the MCP import folder holds the network file "baseline.nc"
    And the MCP storage holds project "gb" with no network
    When an MCP client imports "baseline.nc" as network "baseline" of "gb" and waits for it
    Then the MCP import has succeeded
    And network "baseline" of "gb" is at version 1

  Scenario: An AI client cannot import a file from outside the import folder
    Given a network file beside the MCP import folder that cannot be read
    And the MCP storage holds project "gb" with no network
    When an MCP client imports "../outside.nc" as network "baseline" of "gb"
    Then the MCP call is refused because the file "is not inside the import folder"
    And the MCP storage holds no network "baseline" in project "gb"

  Scenario: An AI client's batch of edits is one new version
    Given the MCP storage holds project "gb" with network "zonal"
    When an MCP client changes 3 components of network "zonal" of "gb" in one call
    And an MCP client calls "list_versions" for network "zonal" of "gb"
    Then the MCP answer lists 2 versions

  Scenario: An AI client cannot write over an edit made in the UI meanwhile
    Given the MCP storage holds project "gb" with network "zonal"
    And an MCP client has read network "zonal" of "gb"
    And network "zonal" of "gb" is edited in the UI
    When an MCP client changes 3 components of network "zonal" of "gb" from the version it read
    Then the MCP call is refused naming the current version of network "zonal" of "gb"
    And network "zonal" of "gb" is at version 2

  Scenario: An AI client cannot write over a workflow saved in the editor meanwhile
    Given the MCP storage holds project "gb" with workflow "raise-gas"
    And an MCP client has read workflow "raise-gas" of "gb"
    And workflow "raise-gas" of "gb" is saved in the editor
    When an MCP client saves workflow "raise-gas" of "gb" from the version it read
    Then the MCP call is refused naming the current version of workflow "raise-gas" of "gb"
    And workflow "raise-gas" of "gb" is at version 2

  Scenario: An AI client runs a stored workflow and follows the run to its end
    Given the MCP storage holds project "gb" with network "zonal"
    And the MCP storage holds workflow "load-zonal" of "gb" that loads and saves network "zonal"
    When an MCP client runs workflow "load-zonal" of "gb" on network "zonal" and follows the run
    Then the MCP workflow run has succeeded with 2 steps
    And network "zonal" of "gb" is at version 2

  Scenario: An AI client builds a workflow step by step and runs it
    Given the MCP storage holds project "gb" with network "zonal"
    And the MCP storage holds workflow "load-zonal" of "gb" that loads and saves network "zonal"
    When an MCP client adds a step to workflow "load-zonal" of "gb" that sets the capacity of "wind" to 30 MW
    And an MCP client runs workflow "load-zonal" of "gb" on network "zonal" and follows the run
    Then the MCP workflow run has succeeded with 3 steps
    And generator "wind" of network "zonal" of "gb" has a capacity of 30 MW

  Scenario: An AI client moves a step into a function and runs the workflow
    Given the MCP storage holds project "gb" with network "zonal"
    And the MCP storage holds workflow "load-zonal" of "gb" that loads and saves network "zonal"
    When an MCP client adds a step to workflow "load-zonal" of "gb" that sets the capacity of "wind" to 30 MW
    And an MCP client puts that step of workflow "load-zonal" of "gb" in a function that takes the capacity, and calls it with an input of 45 MW
    And an MCP client runs workflow "load-zonal" of "gb" on network "zonal" and follows the run
    Then the MCP workflow run has succeeded with 3 steps
    And generator "wind" of network "zonal" of "gb" has a capacity of 45 MW

  Scenario: An AI client runs a workflow from a step of an earlier run and reads a step's output
    Given the MCP storage holds project "gb" with network "zonal"
    And the MCP storage holds workflow "load-zonal" of "gb" that loads and saves network "zonal"
    When an MCP client runs workflow "load-zonal" of "gb" on network "zonal" and follows the run
    And an MCP client runs workflow "load-zonal" of "gb" again from step "save" and follows the run
    Then the MCP workflow run has succeeded, reusing step "load" of the run before it
    And the MCP output of step "save" names the version of network "zonal" of "gb" that the run wrote

  Scenario: An AI client solves a network and follows the solve to its end
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client solves network "grid" of "aus" and waits for the run
    Then the MCP run has succeeded and wrote a version of network "grid" of "aus" that holds results

  Scenario: An AI client starts a solve and reads its state without waiting for its end
    Given each solve of the MCP server runs until its process ends
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client solves network "grid" of "aus" and reads the run one time
    Then the MCP run has not ended, and its read waited for nothing

  Scenario: An AI client reads a solve's results as a summary and in pages
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client solves network "grid" of "aus" and waits for the run
    And an MCP client calls "get_results_summary" for network "grid" of "aus"
    Then the MCP summary names the version the run wrote, and holds an objective
    And the MCP output "p" of generator "sa_solar" of network "grid" of "aus" reads whole in pages of 2 timesteps

  Scenario: An AI client exports a solved version into the export folder
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client solves network "grid" of "aus" and waits for the run
    And an MCP client exports the version the run wrote and waits for the file
    Then the MCP export folder holds that file and no other
