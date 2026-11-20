Feature: Importing a network file

  The modeller imports a PyPSA NetCDF file into a project, as a new network with the
  name they give it.

  Scenario: An imported file becomes a network holding what the file holds
    Given a project
    And the example network file "example_3.nc"
    When the modeller imports the file as network "iberia"
    Then the network holds what the file holds
    And network "iberia" holds only its first version

  Scenario: An imported file holds the components of the file
    Given a project
    And a network file holding 2 buses and 1 generator
    When the modeller imports the file as network "small"
    Then network "small" counts 2 buses and 1 generator

  Scenario: A file whose network has no name imports under the name the modeller gives
    Given a project
    And a network file whose network has no name
    When the modeller imports the file as network "iberia"
    Then network "iberia" counts 2 buses and 1 generator

  Scenario: A file whose network has a name of its own imports under the name the modeller gives
    Given a project
    And a network file whose network is named "elsewhere"
    When the modeller imports the file as network "iberia"
    Then network "iberia" counts 2 buses and 1 generator
    And the project lists no network "elsewhere"

  Scenario: A file with no components imports as an empty network over the file's snapshots
    Given a project
    And a network file holding no components
    When the modeller imports the file as network "skeleton"
    Then network "skeleton" counts no components
    And the network's snapshots are "now"

  Scenario: Snapshots the file holds as datetimes are labelled as PyPSA writes them to a CSV
    Given a project
    And a network file whose snapshots are 2 hourly datetimes from 2013-01-01
    When the modeller imports the file as network "dated"
    Then the network's snapshots are "2013-01-01 00:00:00", "2013-01-01 01:00:00"

  Scenario: Snapshots the file holds as text keep their text
    Given a project
    And a network file whose snapshots are the text 2013-01-01T00:00 and 2013-01-01T01:00
    When the modeller imports the file as network "labelled"
    Then the network's snapshots are "2013-01-01T00:00", "2013-01-01T01:00"

  Scenario: A column the framework does not declare is kept on its component
    Given a project
    And a network file whose buses carry a column PyPSA does not declare
    When the modeller imports the file as network "forked"
    Then bus "b0" keeps the undeclared "country" as "DE"

  Scenario: A file whose time axis is not one list of snapshots is refused
    Given a project
    And a network file whose snapshots each name a period and a time
    When the modeller tries to import the file as network "iberia"
    Then the import is refused because the snapshots are not one list
    And the project lists no network "iberia"

  Scenario: A file that is not a network is refused
    Given a project
    And a network file that is not a network
    When the modeller tries to import the file as network "iberia"
    Then the import is refused because the file is not a network file
    And the project lists no network "iberia"
