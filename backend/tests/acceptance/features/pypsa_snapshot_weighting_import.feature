Feature: Importing a PyPSA network keeps its snapshot weightings

  Scenario: An import keeps the file's snapshot weightings
    Given a project
    When the modeller imports the PyPSA file "model energy"
    Then every snapshot weighting of the network is 3 at each snapshot
    And the import gives no warning about snapshot weightings

  Scenario: An import keeps snapshot weightings that differ from each other
    Given a project
    And a PyPSA file whose objective and generators weightings are 3 and whose stores weighting is 1
    When the modeller imports that file
    Then the objective weighting of the network is 3 at each snapshot
    And the generators weighting of the network is 3 at each snapshot
    And the stores weighting of the network is 1 at each snapshot

  Scenario: An import of a legacy file applies its one weighting to all three
    Given a project
    When the modeller imports the legacy PyPSA file whose snapshot weighting is 3
    Then every snapshot weighting of the network is 3 at each snapshot
    And the import gives no warning about snapshot weightings

  Scenario: An import keeps a snapshot weighting of 0
    Given a project
    And a PyPSA file whose objective weighting is 3, 0, 3, 3
    When the modeller imports that file
    Then the objective weighting of the network is 3, 0, 3, 3

  Scenario: An import whose snapshot weightings are all 1 changes nothing about them
    Given a project
    And a PyPSA file whose snapshot weightings are all 1
    When the modeller imports that file
    Then every snapshot weighting of the network is 1 at each snapshot
    And the import gives no warning about snapshot weightings
    And comparing the network with the same network built with no snapshot weightings shows no change to them

  @python_only
  Scenario: A PyPSA network built in Python keeps its snapshot weightings
    Given a project
    And a PyPSA network in the notebook whose snapshots each weigh 3
    When the modeller imports that network into the project
    Then every snapshot weighting of the network is 3 at each snapshot
