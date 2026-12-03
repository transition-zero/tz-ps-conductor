# Bound to tests/steps/mcp_server.py and run by tests/test_features.py.
#
# An AI client reaches Conductor's MCP server through the MCP SDK's in-memory client, so
# these scenarios exercise the tools and not the transport. The API they read and solve
# through runs in the same process, on the same storage.

Feature: Reading and building networks through the MCP server

  Scenario: An AI client finds every tool, and the read tools change nothing
    When an MCP client lists the tools
    Then the MCP tools are "add_components, compare_versions, copy_component_values, copy_network, create_network, create_project, get_import, get_network, import_network_file, list_components, list_networks, list_projects, list_versions, remove_components, restore_version, set_timesteps, slice_timesteps, summarise_series, update_components, update_constraints, write_series"
    And the MCP tools "compare_versions, get_import, get_network, list_components, list_networks, list_projects, list_versions, summarise_series" are read-only and publish their output shape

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
