# Bound to tests/steps/capabilities.py and run by tests/test_features.py.
#
# The config can name GIT while the server runs on JSON files, so each answer is read
# off the warehouse the server opened, not off the config.

Feature: What this server can do

  Scenario: A git-backed warehouse keeps every version of a network
    Given a running API against an empty git-backed warehouse
    When the capabilities are read
    Then the API answers 200
    And network history is available, because "configured"

  Scenario: A file-backed warehouse the config names keeps one version
    Given a running API against an empty file-backed warehouse
    When the capabilities are read
    Then the API answers 200
    And network history is not available, because "configured"
    And the network history detail is "This storage keeps only the current version of each network."

  Scenario: A server whose config names no warehouse kind keeps every version where git is installed
    Given a running API whose config names no warehouse kind, on a machine with git
    When the capabilities are read
    Then the API answers 200
    And network history is available, because "configured"

  Scenario: A server that falls back for want of git says how to keep every version
    Given a running API whose config names no warehouse kind, on a machine without git
    When the capabilities are read
    Then the API answers 200
    And network history is not available, because "git-not-installed"
    And the network history detail is "git is not installed. Install git, or set storage.warehouse_kind."

  Scenario: A Mac whose only git is the stub that asks to install the developer tools falls back
    Given a running API whose config names no warehouse kind, on a Mac whose only git is the stub without the Command Line Tools
    When the capabilities are read
    Then the API answers 200
    And network history is not available, because "git-not-installed"
    And the network history detail is "git is not installed. Install git, or set storage.warehouse_kind."

  Scenario: The capabilities are served with an ETag, to be revalidated before reuse
    Given a running API against an empty git-backed warehouse
    When the capabilities are read
    And the capabilities are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused

  Scenario: The ETag moves when the server restarts onto other storage
    Given a running API against an empty git-backed warehouse
    When the capabilities are read
    And the server restarts against an empty file-backed warehouse
    And the capabilities are read again with the ETag they were served
    Then the API answers 200
    And network history is not available, because "configured"
