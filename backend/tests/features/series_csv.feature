# Bound to tests/steps/series_csv.py and run by tests/test_features.py.
#
# The CSV network is built from contracts/fixtures/wide-series.json: its timesteps, a
# generator for each of its components, and the p_max_pu series its `series` gives. Its
# `csv` is what the frontend's writeWideCsv writes for the same series, which
# frontend/src/features/series/csv.test.ts checks, so a file equal to it reads back
# through Import a sheet as all unchanged. The components are named in the fixture's
# order, which is not the order the network sorts them in. "idle" holds no series, so its
# column is empty: the file is the template a person fills in.

Feature: Downloading one attribute's series across a set of components as a CSV

  Scenario Outline: The file is the one writeWideCsv writes for the same series on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the CSV network
    When the CSV of the fixture's components is downloaded at the current version
    Then the API answers 200
    And the answer is a CSV attachment named "generators-p_max_pu.csv"
    And the file is the fixture's CSV, byte for byte

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A component that holds no series gets an empty column, and the columns keep the order asked for
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of "plain, idle, +plus" is downloaded at the current version
    Then the API answers 200
    And the file's header is "timestep,plain [per unit],idle [per unit],'+plus [per unit]"
    And the file's rows are "2030-01-01T00:00,0.3333333333333333,,2.5e-10, 2030-01-01T01:00,1e+21,,10000000000000000, '=2030-01-01T02:00,0.000015,,0.1, 2030-01-01T03:00,123456789012345680000,,7"

  Scenario: A component name or a time label that a spreadsheet would run as a formula is guarded
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of "=SUM(A1)" is downloaded at the current version
    Then the API answers 200
    And the file's header is "timestep,'=SUM(A1) [per unit]"
    And the file's time labels are "2030-01-01T00:00, 2030-01-01T01:00, '=2030-01-01T02:00, 2030-01-01T03:00"

  Scenario: A set where no component holds a series is the template, every value empty
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of "idle" is downloaded at the current version
    Then the API answers 200
    And the file's header is "timestep,idle [per unit]"
    And the file's rows are "2030-01-01T00:00,, 2030-01-01T01:00,, '=2030-01-01T02:00,, 2030-01-01T03:00,"

  Scenario: The file is the pinned version's, whatever was saved since
    Given a running API against an empty versioned warehouse
    And project "acme" holds the CSV network
    And the network's current version is remembered
    When the series change {"generators": {"p_max_pu": {"plain": [9.0, 9.0, 9.0, 9.0]}}} is sent
    Then the API answers 200
    When the CSV of the fixture's components is downloaded at the remembered version
    Then the API answers 200
    And the file is the fixture's CSV, byte for byte

  Scenario: A version the network no longer holds is refused on an unversioned warehouse
    Given a running API against an empty unversioned warehouse
    And project "acme" holds the CSV network
    And the network's current version is remembered
    When the series change {"generators": {"p_max_pu": {"plain": [9.0, 9.0, 9.0, 9.0]}}} is sent
    Then the API answers 200
    When the CSV of the fixture's components is downloaded at the remembered version
    Then the API answers 404
    And the problem is a "version-not-found"

  Scenario: A CSV of a url token the framework does not declare is refused
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of type "widgets" is downloaded at the current version
    Then the API answers 422
    And the problem is a "unknown-component-type"

  Scenario: A CSV of a network that does not exist is refused
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of network "ghost" is downloaded at the current version
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario: A template whose staged series cannot be read is refused before the file starts
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When every read of the staged series fails
    And the CSV of "idle" is downloaded at the current version
    Then the API answers 500
    And the problem is a "internal-error"
    And the object store holds no staged object

  Scenario: A download leaves no object behind
    Given a running API against an empty warehouse
    And project "acme" holds the CSV network
    When the CSV of the fixture's components is downloaded at the current version
    Then the API answers 200
    And the object store holds no staged object
