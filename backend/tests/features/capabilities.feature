# Bound to tests/steps/capabilities.py and run by tests/test_features.py.
#
# The config can name GIT while the server runs on JSON files, so each answer is read
# off the warehouse the server opened, not off the config.

Feature: What this server can do

  Scenario: A versioned warehouse keeps every version of a network
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And network history is available, because "configured"

  Scenario: An unversioned warehouse the config names keeps one version
    Given a running API against an empty unversioned warehouse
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

  Scenario Outline: A server whose config names no kind and sets no warehouse setting falls back for want of git
    Given a running API whose config names no warehouse kind and holds the warehouse settings <settings>, on a machine without git
    When the capabilities are read
    Then the API answers 200
    And network history is not available, because "git-not-installed"

    Examples:
      | settings            |
      | {}                  |
      | {"git_path": null}  |

  Scenario: A Mac whose only git is the stub that asks to install the developer tools falls back
    Given a running API whose config names no warehouse kind, on a Mac whose only git is the stub without the Command Line Tools
    When the capabilities are read
    Then the API answers 200
    And network history is not available, because "git-not-installed"
    And the network history detail is "git is not installed. Install git, or set storage.warehouse_kind."

  Scenario: A versioned warehouse keeps the measures a run computes
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And run measures are available, because "configured"

  Scenario: An unversioned warehouse keeps the measures a run computes
    Given a running API against an empty unversioned warehouse
    When the capabilities are read
    Then the API answers 200
    And run measures are available, because "configured"

  Scenario: A warehouse that keeps no run values says that a run's measures cannot be read
    Given a running API against an empty warehouse that keeps no run values
    When the capabilities are read
    Then the API answers 200
    And run measures are not available, because "storage-keeps-no-measures"
    And the run measures detail is "This storage does not keep the measures a run computes. Set storage.warehouse_kind to GIT or NON_VERSIONED to keep them."

  Scenario: A server with the workflow engine shows and starts workflow runs
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And workflow runs are available, because "configured"
    And the workflow runs detail is "This server shows workflow runs, and starts them with the steps that it installs."

  Scenario: A server without the workflow engine shows no workflow run
    Given a running API against an empty versioned warehouse, with no workflow engine
    When the capabilities are read
    Then the API answers 200
    And workflow runs are not available, because "workflow-engine-not-installed"
    And the workflow runs detail is "This server installs no workflow engine, so it neither shows nor starts workflow runs. Install the 'tz-ps-workflow' package."

  Scenario: The capabilities are served with an ETag, to be revalidated before reuse
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    And the capabilities are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused

  Scenario: The ETag moves when the server restarts onto other storage
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    And the server restarts against an empty unversioned warehouse
    And the capabilities are read again with the ETag they were served
    Then the API answers 200
    And network history is not available, because "configured"

  Scenario: A server whose config names no run keeping keeps only the latest run
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And run history is not available, because "latest-run-only"
    And the run history detail is "Only the latest run of each workflow is kept, for 30 days."

  Scenario: A server set to keep every run keeps the earlier runs of each workflow
    Given a running API that keeps every run of each workflow
    When the capabilities are read
    Then the API answers 200
    And run history is available, because "every-run"
    And the run history detail is "Every run of each workflow is kept, for 30 days."

  Scenario: A server whose config names a run keeping nobody offers does not start
    Given a config that keeps "some" runs
    When the API starts
    Then the start fails, naming the "run_history" config
