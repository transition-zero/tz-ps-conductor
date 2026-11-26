# Bound to tests/steps/network_resolution.py and run by tests/test_features.py.
#
# The resolution is the duration of each snapshot, an ISO 8601 duration such as PT1H.
# set_time_axis applies its rules only when a call gives one; the timesteps setter and a
# call with no resolution keep the rules network_timesteps.feature describes. "A network
# on a stub framework" is the one attachments.feature builds: snapshots t0, t1 and t2 and
# a series on Generator g. Unless a step says otherwise, an hourly axis starts at
# 2030-01-01 00:00.

Feature: The resolution of a network's time axis

  Scenario Outline: A positive fixed duration is accepted as the resolution
    Given a network on a stub framework
    When the modeller sets the time axis with resolution "<value>" and saves
    Then the saved version reads back the resolution "<value>"

    Examples:
      | value |
      | P1D   |
      | PT1H  |
      | PT30M |
      | PT15M |

  Scenario Outline: A resolution that is not a positive fixed duration is refused over HTTP
    Given a saved network on a stub framework with an hourly time axis and no resolution
    When a client sets the time axis with resolution "<value>" through the time-axis endpoint
    Then the response is 422 "validation-failed" with an error entry at the resolution that names "<value>"
    And the network's time axis and resolution are unchanged

    Examples:
      | value         |
      | PT0S          |
      | -PT1H         |
      | P1M           |
      | P1Y           |
      | P99999999999D |
      | P١D           |

  Scenario: Snapshots that are not ascending are refused when the time axis is set
    Given a network on a stub framework
    When the modeller sets the time axis to snapshots at 01:00 and 00:00 with resolution "PT1H"
    Then the setter refuses it
    And the network's time axis is unchanged

  Scenario: The resolution survives a save and a restart
    Given a network on a stub framework with a time axis of 48 snapshots and resolution "PT30M", saved
    When Composer is stopped and started again and the network is loaded
    Then the network's resolution is "PT30M"

  Scenario: The handover carries the resolution beside the timesteps
    Given a saved network on a stub framework with resolution "PT30M" and a stub solver that records its input handover
    When the modeller submits a run
    Then the input handover document holds the resolution "PT30M" beside its timesteps

  Scenario: An unset resolution is inferred from the first gap
    Given a saved network on a stub framework with snapshots at 00:00, 01:00 and 02:00 and no resolution
    And a stub solver that records its input handover
    When the modeller submits a run
    Then the input handover document holds the resolution "PT1H"

  Scenario: A resolution on a PyPSA network is stored and does not change its solve
    Given a saved PyPSA network with three hourly snapshots and no resolution, solved once
    When a client sets its time axis to the same snapshots with resolution "PT1H" through the time-axis endpoint, and the modeller solves it
    Then the saved version reads back the resolution "PT1H"
    And the new solve's objective equals the first solve's
    And the version published from the new solve reads back the resolution "PT1H"

  Scenario Outline: A resolution that is not a positive fixed duration is refused by the Python setter
    Given a network on a stub framework with an hourly time axis and no resolution
    When the modeller sets the time axis to the same snapshots with resolution "<value>"
    Then the setter refuses it, naming "<value>"
    And the network's time axis and resolution are unchanged

    Examples:
      | value         |
      | PT0S          |
      | -PT1H         |
      | P1M           |
      | P1Y           |
      | P99999999999D |
      | P١D           |

  Scenario: A version with no resolution stores no resolution field
    Given a saved PyPSA network with three hourly snapshots and no resolution
    When the modeller sets a generator's marginal cost and saves
    Then the stored version document holds no "resolution" key

  Scenario: Setting the timesteps with no resolution keeps today's rules
    Given a network on a stub framework with no series
    When the modeller sets its timesteps to "b", "a" and "c" with no resolution
    Then the network's timesteps are "b", "a" and "c", in that order
    And its resolution is unset

  Scenario Outline: Setting new timesteps with no resolution drops the resolution
    Given a saved network on a stub framework with no series, an hourly time axis and resolution "PT1H"
    When <who> sets its timesteps to "2030-01-01T00:00:00", "2030-01-02T00:00:00" and "2030-01-03T00:00:00" with no resolution <through>
    Then the stored network's timesteps are "2030-01-01T00:00:00", "2030-01-02T00:00:00" and "2030-01-03T00:00:00", in that order, and its resolution is unset

    Examples:
      | who          | through                        |
      | the modeller | and saves                      |
      | a client     | through the time-axis endpoint |

  Scenario: Labels that are not timestamps hand over no resolution
    Given a saved network on a stub framework with timesteps "low", "mid" and "high" and no resolution
    And a stub solver that records its input handover
    When the modeller submits a run
    Then the stub solver is called
    And the input handover document holds no resolution

  Scenario Outline: Setting the time axis with the same number of snapshots keeps every series by position
    Given a saved network on a stub framework with snapshots at 2030-01-01 00:00, 01:00 and 02:00 and one input series of 10, 20 and 30
    When the modeller sets the time axis to <snapshots> with resolution "PT1H"
    Then <outcome>

    Examples:
      | snapshots                         | outcome                                                                                    |
      | 2030-02-01 00:00, 01:00 and 02:00 | the series reads 10, 20 and 30 on the new snapshots                                        |
      | 2030-02-01 00:00 and 01:00        | the change is refused because the network holds an input series, and the axis is unchanged |

  Scenario: Changing only the resolution is allowed while the network holds series
    Given a saved network on a stub framework with snapshots at 00:00 and 01:00, no resolution and one input series
    When the modeller sets the time axis to the same snapshots with resolution "PT1H" and saves
    Then the save succeeds and the saved version reads back the resolution "PT1H"
    And the series is unchanged

  Scenario Outline: A resolution given with labels that are not timestamps is refused
    Given a saved network on a stub framework with no series, no resolution and the timesteps "t0" and "t1"
    When <who> sets the time axis to "low", "mid" and "high" with resolution "PT1H" <through>
    Then <refusal>
    And the network's timesteps are still "t0" and "t1", and its resolution is unset

    Examples:
      | who          | through                        | refusal                                                                                       |
      | the modeller | in Python                      | the setter refuses it, naming "low"                                                           |
      | a client     | through the time-axis endpoint | the response is 422 "validation-failed" with an error entry at the timesteps that names "low" |
