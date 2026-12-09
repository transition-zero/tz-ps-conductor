# Bound to tests/steps/demo_data_seed.py and run by tests/test_features.py.
#
# The server writes the demo project in its own start-up, so a desktop user, a wheel
# install and both modes of the container all open an app that holds something. A marker
# under the storage root's `state/` directory records that the seed ran, so a person who
# deletes every project keeps an empty app.

Feature: A new storage root is given a demo project

  Scenario: A first start on an empty storage root writes the demo project
    Given the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the server has started on the storage root
    When the projects are listed
    Then the API answers 200
    And the project listing reads "Demo"
    And project "Demo" holds the networks "dispatch, short-of-supply"

  Scenario: A restart writes nothing more
    Given the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the server has started on the storage root
    When the server starts again
    And the projects are listed
    Then the project listing reads "Demo"
    And project "Demo" holds the networks "dispatch, short-of-supply"

  Scenario: A start on a root that holds a project of the person's own writes nothing
    Given the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the storage root already holds the project "mine"
    And the server has started on the storage root
    When the projects are listed
    Then the project listing reads "mine"

  Scenario: A start after a kill cut the first seed short adds the networks it lacks
    Given the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the storage root holds the demo project with only its first network
    And the server has started on the storage root
    When the projects are listed
    Then the project listing reads "Demo"
    And project "Demo" holds the networks "dispatch, short-of-supply"

  Scenario: A person who deletes every project keeps an empty app
    Given the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the server has started on the storage root
    And every project has been deleted
    When the server starts again
    And the projects are listed
    Then the project listing is empty

  Scenario: A config that switches the seed off writes nothing
    Given the config sets "seed.demo_data" to false
    And the server has started on the storage root
    When the projects are listed
    Then the project listing is empty

  Scenario: The environment variable switches the seed off over a config that leaves it on
    Given the config sets "seed.demo_data" to true
    And the environment variable "TZ_PS_CONDUCTOR_SEED" is "0"
    And the server has started on the storage root
    When the projects are listed
    Then the project listing is empty

  Scenario: The environment variable switches the seed on over a config that turns it off
    Given the config sets "seed.demo_data" to false
    And the environment variable "TZ_PS_CONDUCTOR_SEED" is "1"
    And the server has started on the storage root
    When the projects are listed
    Then the project listing reads "Demo"
