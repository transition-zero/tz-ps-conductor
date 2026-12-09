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

  Scenario: A server with the workflow engine shows and starts workflow runs
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And workflow runs are available, because "configured"
    And the workflow runs detail is "This server shows workflow runs, and starts them with the steps that it installs."

  Scenario: A server without the workflow engine says that a run it starts never runs
    Given a running API against an empty versioned warehouse, with no workflow engine
    When the capabilities are read
    Then the API answers 200
    And workflow runs are not available, because "workflow-engine-not-installed"
    And the workflow runs detail is "This server installs no workflow engine, so a run that starts here waits and never runs. Install the 'tz-ps-workflow' package, or read the server log for the error that stopped an installed engine from loading."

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
  Scenario: The server lists the network file formats that the installed file packages advertise
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And network files are available, because "configured"
    And the network files detail is "This server installs these network file formats."
    And the network files list "pypsa-netcdf", titled "PyPSA NetCDF", for framework "PyPSA" with the file extension ".nc"
    And the network file format "pypsa-netcdf" can import and can export

  @calliope
  Scenario: The server lists both Calliope formats, and marks the model.yaml as one it cannot import over HTTP
    Given a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And the network files list "calliope-netcdf", titled "Calliope NetCDF", for framework "Calliope" with the file extension ".nc"
    And the network file format "calliope-netcdf" can import and can export
    And the network files list "calliope-yaml", titled "Calliope model.yaml", for framework "Calliope" with the file extension ".yaml"
    And the network file format "calliope-yaml" cannot import and cannot export

  Scenario: A format whose class reads and writes can import and export, until its package is removed
    Given an installed file package that advertises a format "example-netcdf" whose class reads and writes
    And a running API against an empty versioned warehouse
    When the capabilities are read
    Then the network file format "example-netcdf" can import and can export
    When the file package is removed
    And the server restarts against an empty versioned warehouse
    And the capabilities are read again with the ETag they were served
    Then the API answers 200
    And the network files do not list "example-netcdf"

  Scenario: A format whose class only reads can import and cannot export
    Given an installed file package that advertises a format "example-netcdf" whose class only reads
    And a running API against an empty versioned warehouse
    When the capabilities are read
    Then the network file format "example-netcdf" can import and cannot export

  Scenario: A format whose class only reads files that name other files is listed, and imports nothing
    Given an installed file package that advertises a format "example-yaml" whose class only reads files that name other files
    And a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And the network file format "example-yaml" cannot import and cannot export

  Scenario: A server with no file package reads and writes no network files
    Given an installation where no file package advertises a network file format
    And a running API against an empty versioned warehouse
    When the capabilities are read
    Then the API answers 200
    And network files are not available, because "configured"
    And the network files detail is "This server reads and writes no network files. Install a file package for the framework you use."
