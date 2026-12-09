# Bound to tests/steps/app_version.py and run by tests/test_features.py.
#
# The version is the wheel's own metadata, stamped when the wheel is built. A source
# checkout has no such distribution, and says so rather than borrowing a number.

Feature: The app says which version it is

  Scenario: An installed release serves its version on the stable channel
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And a running API against an empty warehouse
    When the version is read
    Then the API answers 200
    And the version is "1.2.3" on the "stable" channel

  Scenario: An installed nightly serves its version on the nightly channel
    Given the tz-ps-conductor distribution is installed at version "1.2.4.dev20261001"
    And a running API against an empty warehouse
    When the version is read
    Then the API answers 200
    And the version is "1.2.4.dev20261001" on the "nightly" channel

  Scenario: A source checkout serves a version that names no release
    Given no tz-ps-conductor distribution is installed
    And a running API against an empty warehouse
    When the version is read
    Then the API answers 200
    And the version is "0.0.0+dev" on the "dev" channel

  Scenario: The API description carries the same version
    Given the tz-ps-conductor distribution is installed at version "1.2.3"
    And a running API against an empty warehouse
    When the API description is read
    Then the API answers 200
    And the description's version is "1.2.3"
