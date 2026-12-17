# Bound to tests/steps/mcp_server.py and run by tests/test_features.py.
#
# An AI client reaches Conductor's MCP server through the MCP SDK's in-memory client, so
# these scenarios exercise the tools and not the transport. The API they read and solve
# through runs in the same process, on the same storage.

Feature: Reading and building networks through the MCP server

  Scenario: An AI client finds every tool, and the read tools change nothing
    When an MCP client lists the tools
    Then the MCP tools are "add_components, cancel_run, compare_versions, copy_component_values, copy_network, create_network, create_project, export_results, export_series, get_export, get_import, get_network, get_results_summary, get_run, import_network_file, list_components, list_constraints, list_networks, list_projects, list_runs, list_versions, read_constraint_cells, read_input_series, read_output_series, read_timesteps, remove_components, remove_labels, rename_network, restore_version, set_dimensions, set_timesteps, show_chart, show_map, slice_timesteps, solve_network, summarise_series, update_components, update_constraints, write_series"
    And the MCP tools "compare_versions, get_import, get_network, get_results_summary, get_run, list_components, list_constraints, list_networks, list_projects, list_runs, list_versions, read_constraint_cells, read_input_series, read_output_series, read_timesteps, show_chart, show_map, summarise_series" are read-only and publish their output shape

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

  Scenario: An AI client titles its edit, and names the version as the History tab does
    Given the MCP storage holds project "gb" with network "zonal"
    When an MCP client adds a bus to network "zonal" of "gb" under the title "Add the east bus"
    Then the MCP answer names version 2 "Add the east bus"
    And network "zonal" of "gb" is at version 2

  Scenario: An AI client renames a network and keeps its versions
    Given the MCP storage holds project "gb" with network "zonal"
    When an MCP client renames network "zonal" of "gb" to "nodal"
    Then the MCP answer names network "nodal" of project "gb"
    And the MCP storage holds no network "zonal" in project "gb"

  Scenario: An AI client has no tool that deletes a network until the settings allow deletes
    Given the MCP storage holds project "gb" with network "zonal"
    When an MCP client lists the tools
    Then the MCP tools hold no "delete_network"
    When the MCP settings allow deletes
    And an MCP client deletes network "zonal" of "gb"
    Then the MCP storage holds no network "zonal" in project "gb"

  Scenario: An AI client cannot write over an edit made in the UI meanwhile
    Given the MCP storage holds project "gb" with network "zonal"
    And an MCP client has read network "zonal" of "gb"
    And network "zonal" of "gb" is edited in the UI
    When an MCP client changes 3 components of network "zonal" of "gb" from the version it read
    Then the MCP call is refused naming the current version of network "zonal" of "gb"
    And network "zonal" of "gb" is at version 2

  Scenario: An AI client changes one custom constraint and the others stay
    Given the MCP storage holds project "gb" with network "zonal"
    And network "zonal" of "gb" holds the custom constraints "wind_cap, bus_cap"
    When an MCP client changes the custom constraint "wind_cap" of network "zonal" of "gb"
    And an MCP client calls "list_constraints" for network "zonal" of "gb"
    Then the MCP answer lists the custom constraints "wind_cap, bus_cap"
    And the MCP answer holds the changed custom constraint "wind_cap"

  Scenario: An AI client reads the timestep labels before it slices a network
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client keeps the first 2 timesteps it reads of network "grid" of "aus"
    Then network "grid" of "aus" holds the first 2 of its timesteps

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

  Scenario: An AI client reads the results of each stochastic scenario of a solve
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client gives network "grid" of "aus" the stochastic scenarios "low, high" with more load in "high"
    And an MCP client solves network "grid" of "aus" and waits for the run
    Then the MCP run has succeeded and wrote a version of network "grid" of "aus" that holds results
    And an MCP read of the results of network "grid" of "aus" that names no stochastic scenario is refused
    And the MCP results of network "grid" of "aus" differ between the stochastic scenarios "low" and "high"

  Scenario: An AI client exports a solved version into the export folder
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client solves network "grid" of "aus" and waits for the run
    And an MCP client exports the version the run wrote and waits for the file
    Then the MCP export folder holds that file and no other

  Scenario Outline: An AI client writes a network's series from a <file_type> file and the network holds them
    Given the MCP import folder holds the <file_type> file "<file>" giving generators "vic_wind" and "sa_solar" a value for each timestep
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client writes the series file "<file>" of "p_max_pu" for generators of network "grid" of "aus"
    Then network "grid" of "aus" is at version 4
    And generators "vic_wind" and "sa_solar" of network "grid" of "aus" hold the "p_max_pu" the file gave them

    Examples:
      | file_type | file             |
      | CSV       | p_max_pu.csv     |
      | Parquet   | p_max_pu.parquet |

  Scenario: An AI client cannot write a series from a file outside the import folder
    Given a series file beside the MCP import folder that cannot be read
    When an MCP client builds the three-node network "grid" in project "aus"
    And an MCP client writes the series file "../outside.csv" of "p_max_pu" for generators of network "grid" of "aus"
    Then the MCP call is refused because the file "is not inside the import folder"
    And network "grid" of "aus" is at version 3

  Scenario: An AI client builds a network from component files and series files, and solves it
    Given the MCP import folder holds the three-node network as component files and series files
    When an MCP client creates the empty three-node network "grid" in project "aus"
    And an MCP client adds the components of network "grid" of "aus" from the component files
    And an MCP client writes the series of network "grid" of "aus" from the series files
    Then network "grid" of "aus" is at version 3
    When an MCP client solves network "grid" of "aus" and waits for the run
    Then the MCP run has succeeded and wrote a version of network "grid" of "aus" that holds results

  Scenario: An AI client's component file with a row that does not convert adds none of its components
    Given the MCP import folder holds the component file "buses.csv" with a row whose "v_nom" is "abc"
    When an MCP client creates the empty three-node network "grid" in project "aus"
    And an MCP client adds buses to network "grid" of "aus" from the file "buses.csv"
    Then the MCP call is refused because the file "holds no finite number"
    And network "grid" of "aus" is at version 1
