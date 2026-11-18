Feature: Downloading one value's series across components as a sheet
  The modeller downloads one value's series for a set of components of one type, at one
  version, as a sheet: a column of the snapshots, then a column for each component that
  holds that series, in the order asked for. A spreadsheet runs a cell that starts with "="
  or "+" as a formula, so the sheet guards a name or a snapshot that does.

  Scenario: A sheet has a column for each component that holds the series, in the order asked for
    Given a project with a PyPSA network over the snapshots "t0", "t1", "t2"
    And the network holds generator "plain" on bus "electricity"
    And the network holds generator "idle" on bus "electricity"
    And the network holds generator "+plus" on bus "electricity"
    And the network's generator "plain" holds a p_max_pu series
    And the network's generator "+plus" holds a p_max_pu series
    When the modeller downloads the p_max_pu series of generators "+plus", "idle" and "plain" as a sheet
    Then the sheet has a column for generators "+plus" and "plain", in that order
    And the sheet holds each one's series as set, over the snapshots "t0", "t1", "t2"

  Scenario: A name and a snapshot a spreadsheet would run as a formula are guarded
    Given a project with a PyPSA network over the snapshots "2030-01-01T00:00", "=2030-01-01T01:00"
    And the network holds generator "=SUM(A1)" on bus "electricity"
    And the network's generator "=SUM(A1)" holds a p_max_pu series
    When the modeller downloads the p_max_pu series of generators "=SUM(A1)" as a sheet
    Then the sheet guards "=SUM(A1)" and "=2030-01-01T01:00" from running as formulas

  Scenario: A sheet of components that hold no series is the snapshots alone
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "idle" on bus "electricity"
    When the modeller downloads the p_max_pu series of generators "idle" as a sheet
    Then the sheet has no column but the snapshots "t0", "t1"

  Scenario: A sheet of an earlier version holds that version's values
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    And the network holds generator "plain" on bus "electricity"
    And the network's generator "plain" holds a p_max_pu series
    When the modeller sets the p_max_pu series of generator "plain" to 9, 9
    And the modeller downloads the p_max_pu series of generators "plain" as a sheet at the version before its last change
    Then the sheet holds each one's series as set, over the snapshots "t0", "t1"

  Scenario: A sheet of a network the project does not hold is refused
    Given a project with a PyPSA network over the snapshots "t0", "t1"
    When the modeller downloads the p_max_pu series of generators "plain" of network "ghost" as a sheet
    Then the sheet is refused because the project holds no such network
