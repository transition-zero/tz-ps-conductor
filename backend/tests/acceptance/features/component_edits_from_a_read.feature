Feature: Editing a component from the version read
  Once the modeller has read the network, an edit of one component lands only while the
  network is still at the version read.

  Scenario: A change from the version read is saved
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the modeller has read the network
    When the modeller changes generator "gas" to a marginal_cost of 30
    Then generator "gas" has a marginal_cost of 30
    And the edit makes one new version of the network

  Scenario: A change from an old version is refused, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller changes generator "gas" to a marginal_cost of 30
    Then the edit is refused because the network changed since it was read
    And the edit makes no new version of the network
    And generator "gas" has a marginal_cost of 50

  Scenario: A rename from an old version is refused, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller renames bus "zone_1" to "north"
    Then the edit is refused because the network changed since it was read
    And the edit makes no new version of the network
    And the network holds bus "zone_1"

  Scenario: An addition from an old version is refused, and nothing is written
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the modeller has read the network
    And another modeller has since changed the network's description
    When the modeller adds generator "wind" on bus "zone_1"
    Then the edit is refused because the network changed since it was read
    And the edit makes no new version of the network
    And generator "wind" is no longer in the network
