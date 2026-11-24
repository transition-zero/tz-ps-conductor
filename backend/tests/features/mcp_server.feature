# Bound to tests/steps/mcp_server.py and run by tests/test_features.py.
#
# An AI client reaches Conductor's MCP server through the MCP SDK's in-memory client, so
# these scenarios exercise the tools and not the transport.

Feature: Reading projects and networks through the MCP server

  Scenario: An AI client finds the read tools
    When an MCP client lists the tools
    Then the MCP tools "get_network, list_networks, list_projects" are read-only and publish their output shape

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
