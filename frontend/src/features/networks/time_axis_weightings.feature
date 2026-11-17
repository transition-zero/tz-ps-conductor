@web
Feature: The time axis shows and sets snapshot weightings

  Scenario: The time axis shows each snapshot weighting
    Given a project with the "model energy" network
    When the modeller opens the network's time axis
    Then the time axis shows the weightings as 3 at every snapshot

  Scenario: The modeller sets one weighting for every snapshot
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3 for every snapshot on the time axis
    Then the time axis shows the objective weighting as 3 at every snapshot, and the generators and stores weightings as 1 at every snapshot

  Scenario: The modeller sets every weighting from the snapshot spacing
    Given a project with a PyPSA network whose snapshots are at 00:00, 01:00, 03:00 and 06:00
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis shows the weightings as 1 to 3, 3 values

  Scenario: Setting the weightings from the spacing needs dated snapshots
    Given a project with a PyPSA network whose snapshots are labelled "a", "b" and "c"
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says the snapshots must be dates and times to set weightings from their spacing

  Scenario: Setting the weightings from the spacing needs snapshots in time order
    Given a project with a PyPSA network whose snapshots are at 03:00, 01:00 and 06:00
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says the snapshots must be in increasing time order to set weightings from their spacing

  Scenario: Setting the weightings from the spacing needs 2 snapshots
    Given a project with a PyPSA network over 1 hourly snapshot
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says it needs at least 2 snapshots to set weightings from their spacing
