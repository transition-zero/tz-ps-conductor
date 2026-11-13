@own_server
Feature: Networks saved before snapshot weightings

  Scenario Outline: A network saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller reads the network
    Then every snapshot weighting of the network is 1 at each snapshot
    And the network holds the same series as before

    Examples:
      | warehouse  |
      | JSON       |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: Comparing two versions saved before snapshot weightings shows no weighting change
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller compares the network's last two versions
    Then the comparison shows no change to any snapshot weighting

    Examples:
      | warehouse  |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: Restoring a version saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    And the modeller has set every snapshot weighting to 3
    When the modeller restores the version before
    Then every snapshot weighting of the network is 1 at each snapshot

    Examples:
      | warehouse  |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: A copy of a network saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller copies the network
    Then every snapshot weighting of the copy is 1 at each snapshot

    Examples:
      | warehouse  |
      | JSON       |
      | git JSON   |
      | PostgreSQL |
