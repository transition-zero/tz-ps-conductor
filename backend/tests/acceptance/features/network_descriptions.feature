Feature: Describing a network
  A network's description is part of the network, so a change to it is a new version.

  Scenario: A network made with a description reports it, read alone and listed
    Given a project
    And the project holds network "baseline" described as "2030 pathways"
    Then network "baseline" is described as "2030 pathways"
    And the project lists network "baseline" described as "2030 pathways"

  Scenario: A network made without a description has an empty one
    Given a project with an empty network
    Then network "baseline" is described as ""

  Scenario: Changing a network's description makes a new version
    Given a project with an empty network
    When the modeller describes the network as "2030 pathways"
    Then network "baseline" is described as "2030 pathways"
    And the network has a new version

  Scenario: A description change is refused when the network changed since the modeller read it
    Given a project with an empty network
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller describes the network as "second"
    Then the change is refused because the network changed since it was read
    And network "baseline" is described as "changed by another modeller"

  Scenario: A network's description goes with its project when the project is renamed
    Given a project
    And the project holds network "baseline" described as "2030 pathways"
    When the modeller renames the project
    Then network "baseline" is described as "2030 pathways"
