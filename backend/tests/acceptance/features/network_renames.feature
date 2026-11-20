Feature: Renaming a network
  A renamed network keeps every version, its description and the results of its runs, and
  is found under its new name only. Its earlier runs are listed under the new name.

  Scenario: A renamed network is found under its new name only
    Given a project
    And the project holds network "baseline" described as "2030 pathways"
    When the modeller renames the network to "central"
    Then network "central" is described as "2030 pathways"
    And the project lists network "central"
    And the project no longer lists network "baseline"

  Scenario: Every version moves with the network, and the rename is a version of its own
    Given a project with an empty network
    And the network holds bus "zone_1"
    When the modeller renames the network to "central"
    Then network "central" keeps every version it held, with one more titled "Rename network"

  Scenario: Renaming a network to the name it holds makes no new version
    Given a project with an empty network
    When the modeller renames the network to "baseline"
    Then the network has no new version

  Scenario: A name another network of the project holds is refused
    Given a project with an empty network
    And the project holds network "central"
    When the modeller renames the network to "central"
    Then the network rename is refused because the name is taken
    And the project lists network "baseline"

  Scenario: A rename is refused when the network changed since the modeller read it
    Given a project with an empty network
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller renames the network to "central"
    Then the network rename is refused because the network changed since it was read
    And the project lists network "baseline"

  Scenario: A run solved before its network is renamed still reports its results
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    And the modeller renames the network to "central"
    Then the run succeeds
    And the objective is PyPSA's objective for the "single-snapshot dispatch" network

  @http_only
  Scenario: A network's earlier runs are listed under its new name
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    And the modeller renames the network to "central"
    And the modeller solves the network
    Then network "central" lists the second run and then the first run
    And network "baseline" lists no runs

  @http_only
  Scenario: A network made under the old name lists none of the earlier runs
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    And the modeller renames the network to "central"
    And the modeller makes network "baseline" again from the "single-snapshot dispatch" network
    And the modeller solves the network
    Then network "baseline" lists the second run
    And network "central" lists the first run

  @http_only
  Scenario: A project's earlier runs are listed under its new name
    Given a project with the "single-snapshot dispatch" network
    When the modeller solves the network
    And the modeller renames the project
    Then network "baseline" lists the first run
    And the project lists the first run
    And the project's old name lists no runs
