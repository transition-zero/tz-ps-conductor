Feature: Copying a network
  A copy is a new network, in the same project or another, that starts from one version of
  its source. It holds no results, and its first version names the version it was copied
  from.

  Scenario: A copy holds the description, snapshots, components and series the source holds
    Given a project with an empty network over 2 hourly snapshots
    And the network is described as "2030 pathways"
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30, 20
    When the modeller copies the network as "scenario-a"
    Then network "scenario-a" is described as "2030 pathways"
    And network "scenario-a" holds the network's snapshots
    And network "scenario-a" holds load "demand" on bus "zone_1"
    And load "demand" of network "scenario-a" demands 30, 20

  Scenario: A copy of an earlier version holds what the source held then
    Given a project with an empty network over 2 hourly snapshots
    And the network is described as "2030 pathways"
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network's load "demand" demands 30, 20
    When the modeller copies the version before the network's last change as "scenario-a"
    Then network "scenario-a" is described as "2030 pathways"
    And network "scenario-a" holds the network's snapshots
    And network "scenario-a" holds load "demand" on bus "zone_1"
    And load "demand" of network "scenario-a" holds no demand series

  Scenario: Copying leaves the source as it was
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller copies the network as "scenario-a"
    Then the network has no new version

  Scenario: A copy goes into another project, under a name the source's project already holds
    Given a project with an empty network
    And the network holds bus "zone_1"
    And project "zeta"
    When the modeller copies the network into project "zeta" as "baseline"
    Then network "baseline" of project "zeta" holds bus "zone_1"

  Scenario: A copy goes into the unassigned project
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller copies the network into the unassigned project as "loose"
    Then network "loose" of the unassigned project holds bus "zone_1"

  Scenario: A copy of a network in the unassigned project names that network as its source
    Given the unassigned project holds network "loose"
    And project "zeta"
    When the modeller copies the network into project "zeta" as "kept"
    Then the first version of network "kept" of project "zeta" was copied from the network

  Scenario: A copy of a solved network holds no results
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    Then the run succeeds
    When the modeller copies the network as "scenario-a"
    Then network "scenario-a" is not solved
    And the network's results can still be read

  Scenario: The copy's first version names its source, and a later version does not
    Given a project with an empty network
    And the network holds bus "zone_1"
    And project "zeta"
    When the modeller copies the version before the network's last change into project "zeta" as "scenario-a"
    And the modeller describes network "scenario-a" of project "zeta" as "changed since"
    Then the first version of network "scenario-a" of project "zeta" was copied from the version before the network's last change
    And no later version of network "scenario-a" of project "zeta" was copied from anything

  Scenario: The copy's first version is titled after the source's version
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller copies the network as "scenario-a"
    Then the first version of network "scenario-a" is titled "Copy of baseline v2"

  Scenario: The copy's first version takes the title and description the modeller gives it
    Given a project with an empty network
    When the modeller copies the network as "scenario-a" titled "High demand" and described as "Demand up a tenth"
    Then the first version of network "scenario-a" is titled "High demand"
    And the first version of network "scenario-a" is described as "Demand up a tenth"

  Scenario: A copy onto a name the other project holds is refused, and that network is left as it was
    Given a project with an empty network
    And project "zeta"
    And project "zeta" holds network "taken"
    When the modeller copies the network into project "zeta" as "taken"
    Then the copy is refused because the name is taken
    And network "taken" of project "zeta" holds only its first version
