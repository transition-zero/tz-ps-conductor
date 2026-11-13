Feature: Per-snapshot measures add up to their totals over weighted snapshots

  Scenario Outline: A per-snapshot measure is that snapshot's contribution to the total
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the <measure> of <component> in each snapshot is PyPSA's for the "unequal weightings" network
    And the <measure> of <component> in each snapshot adds up to its total

    Examples:
      | measure    | component       |
      | supply     | generator "gas" |
      | withdrawal | load "demand"   |
      | opex       | generator "gas" |
      | revenue    | generator "gas" |
