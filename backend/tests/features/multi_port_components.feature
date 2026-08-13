# Bound to tests/steps/multi_port_components.py and run by tests/test_features.py.

Feature: Building a component with more ports than the registry lists

  PyPSA lets a Link or a Process grow extra ports per network instance - bus2,
  efficiency2 and so on - from a rule in its code rather than a row in its
  component_attrs CSVs. Sector-coupling models need them: power-to-gas, CHP, an
  electrolyser recovering waste heat. The registry carries the rule so both
  projections admit the same family, and neither stops catching a plain typo.

  Scenario: An electrolyser with waste-heat recovery is attached
    Given a PyPSA network with buses "elec", "h2" and "heat"
    When a link "electrolyser" is attached from "elec" to "h2" and on to "heat"
    Then the link is attached
    And its wire body carries bus2 as "heat" and efficiency2 as 0.2

  Scenario: A process taking gas to electricity and heat is attached
    Given a PyPSA network with buses "gas", "elec" and "heat"
    When a process "chp" is attached from "gas" to "elec" and on to "heat"
    Then the process is attached
    And its wire body carries bus2 as "heat" and rate2 as 0.45

  Scenario: A mistyped attribute is still refused
    Given a PyPSA network with buses "elec", "h2" and "heat"
    When a link is attached with an attribute named "p_nomm"
    Then the attach is refused as an attribute the component does not have
    And the refusal names "p_nomm"

  Scenario Outline: A port numbered <port> is <verdict>
    Given a PyPSA network with buses "elec", "h2" and "heat"
    When a link is attached with an attribute named "<port>"
    Then the attach is <verdict>

    Examples:
      | port    | verdict                                        |
      | bus2    | accepted                                       |
      | bus9    | accepted                                       |
      | bus1000 | accepted                                       |
      | bus02   | refused as an attribute the component does not have |
      | bus1x   | refused as an attribute the component does not have |
      | bus     | refused as an attribute the component does not have |

  Scenario: Ports need not run consecutively
    Given a PyPSA network with buses "elec", "h2" and "heat"
    When a link is attached with an attribute named "bus5"
    Then the attach is accepted

  Scenario: A port may be declared without being connected
    Given a PyPSA network with buses "elec", "h2" and "heat"
    When a link "spare" is attached with an empty bus2
    Then the link is attached
    And its wire body carries bus2 as an empty name

  Scenario Outline: The published schema agrees about <payload>
    Given the generated OpenAPI component schemas
    When a <payload> link body is checked against both projections
    Then both <verdict> it

    Examples:
      | payload    | verdict |
      | multi-port | accept  |
      | mistyped   | reject  |
