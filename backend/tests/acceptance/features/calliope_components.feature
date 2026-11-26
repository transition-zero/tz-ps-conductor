Feature: Building a Calliope network
  Calliope's networks hold four component types: the Global, nodes, techs and tech nodes.
  A value Calliope indexes over carriers or costs is one attribute named
  family[dimension=label,...]. A write refuses a name or a value the framework does not
  allow, and a save refuses a network that breaks one of Calliope's rules. Each refusal
  names the attribute and says why.

  # The two-region notebook network holds global "global"; nodes "region1" and "region2";
  # supply tech "ccgt", at region1 as tech node "ccgt@region1"; demand tech
  # "demand_power", at region2 as tech node "demand_power@region2", with a demand of 1000
  # in each of 48 hourly snapshots; and transmission tech "ac" from region1 to region2,
  # which has no tech node.
  #
  # A tech the modeller adds is a supply tech unless the scenario names its base_tech, and
  # a tech node names the tech and the node its name joins.

  Scenario: Calliope is listed among the installed frameworks at its version
    Then the installed frameworks include "Calliope" at version "0.7.0"

  Scenario: Calliope declares its four component types
    Then Calliope declares 4 component types

  Scenario: An empty Calliope network is made
    Given a project with an empty Calliope network
    Then network "baseline" counts no components

  Scenario: The notebook network is built one component at a time
    Given a project with an empty Calliope network over 48 hourly snapshots
    When the modeller adds the components of the two-region notebook one at a time
    Then network "baseline" counts 1 global, 2 nodes, 3 techs and 2 tech nodes
    And tech "ac" holds base_tech as "transmission"
    And tech "ac" holds link_from as "region1"
    And tech "ac" holds link_to as "region2"

  Scenario: A cost indexed over costs and a series on a tech node are written
    Given a project with an empty Calliope network over 2 snapshots
    And the network holds node "region1"
    When the modeller adds tech "ccgt" holding cost_flow_cap[costs=monetary] 750
    And the modeller adds tech node "ccgt@region1"
    And the modeller changes the series, setting the source_use_max of tech node "ccgt@region1" to 0.5, 0.25
    Then tech "ccgt" holds cost_flow_cap[costs=monetary] as 750
    And the source_use_max series of tech node "ccgt@region1" is 0.5, 0.25

  # A number field reads JSON's true as 1.0, so a family member refuses a boolean as its
  # base does.
  Scenario Outline: A value of a kind the attribute does not take is refused, saying why
    Given a project with an empty Calliope network
    When the modeller adds tech "ccgt" holding <attribute> <value>
    Then the addition is refused because the <attribute> of tech "ccgt" breaks a rule: <message>
    And the addition makes no new version of the network

    Examples:
      | attribute                     | value     | message                                                                              |
      | flow_cap_max                  | "lots"    | Input should be a valid number, unable to parse string as a number                  |
      | base_tech                     | "nuclear" | Input should be 'demand', 'supply', 'conversion', 'storage' or 'transmission'       |
      | carrier_out[carriers=power]   | 3         | must hold what carrier_out holds: Input should be a valid boolean                    |
      | cost_flow_cap[costs=monetary] | true      | a boolean is not a number                                                            |

  Scenario Outline: A series on an attribute that cannot vary, or of the wrong length, is refused
    Given a project with an empty Calliope network over 2 snapshots
    And the network holds node "region1"
    And the network holds tech "ccgt"
    And the network holds tech node "ccgt@region1"
    When the modeller changes the series, setting <series>
    Then the change is refused for <refused>, because <reason>

    Examples:
      | series                                                 | refused                                     | reason                           |
      | the base_tech of tech "ccgt" to 1, 2                   | the base_tech of tech "ccgt"                | it cannot vary over time         |
      | the source_use_max of tech node "ccgt@region1" to 0.5 | the source_use_max of tech node "ccgt@region1" | it holds 1 value for 2 snapshots |

  Scenario Outline: An attribute name that breaks Calliope's naming rules is refused
    Given a project with an empty Calliope network
    When the modeller adds <component_type> "<name>" holding <attribute> 1.0
    Then the addition is refused because the <attribute> of <component_type> "<name>" breaks a rule: <message>

    Examples:
      | component_type | name         | attribute                                    | message                                                                                                                                  |
      | tech           | ccgt         | made_up[carriers=power]                      | names no declared family: 'made_up'                                                                                                      |
      | tech           | ccgt         | cost_flow_cap[costs=monetary,carriers=power] | use the canonical spelling "cost_flow_cap[carriers=power,costs=monetary]"                                                                |
      | tech           | ccgt         | flow_cap_max[carriers=power,hv]              | does not follow the label grammar family[dimension=label,...]: 'flow_cap_max[carriers=power,hv]' holds 'hv', which is not dimension=label |
      | tech           | ccgt         | flow_cap_max[techs=ccgt]                     | "techs" may not be named on Tech                                                                                                         |
      | tech node      | ccgt@region1 | flow_cap_max[nodes=region1]                  | "nodes" may not be named on TechNode                                                                                                     |
      | node           | region1      | available_area[timesteps=2005-01-01]         | "timesteps" may not be named on Node                                                                                                     |

  Scenario: A global not named "global" is refused
    Given a project with an empty Calliope network
    When the modeller adds global "settings"
    Then the addition is refused because the name of global "settings" breaks a rule: a network holds at most one Global, named "global"; rename it to "global" or remove it
    And the addition makes no new version of the network

  Scenario: A second global is refused
    Given a project with an empty Calliope network
    And the network holds global "global"
    When the modeller adds global "settings"
    Then the addition is refused because the name of global "settings" breaks a rule: a network holds at most one Global, named "global"; rename it to "global" or remove it
    And the addition makes no new version of the network

  # The naming rule is about the tech node as a whole, so it is at its name. The
  # transmission rule is about the tech the tech node names, so it is at its tech.
  Scenario Outline: A tech node that breaks the naming or the transmission rule is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    And the network holds node "region2"
    And the network holds tech "ccgt"
    And the network holds transmission tech "ac" from node "region1" to node "region2"
    When the modeller adds tech node "<name>" of tech "<tech>" at node "region1"
    Then the addition is refused because the <attribute> of tech node "<name>" breaks a rule: <message>

    Examples:
      | name         | tech | attribute | message                                                                                    |
      | ccgt-region1 | ccgt | name      | a TechNode is named tech@node; rename it to "ccgt@region1"                                 |
      | ac@region1   | ac   | tech      | "ac" is a transmission tech, which has no TechNode; set the value on Tech "ac" instead     |

  Scenario: A tech node naming a tech the network does not hold is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    When the modeller adds tech node "ccgt@region1"
    Then the addition is refused because tech node "ccgt@region1" names tech "ccgt", which the network does not hold
    And the addition makes no new version of the network

  Scenario: A change to the global changes a setting
    Given a project with an empty Calliope network
    And the network holds global "global" holding ensure_feasibility false
    When the modeller changes global "global" to hold ensure_feasibility true
    Then global "global" holds ensure_feasibility as true
    And the edit makes one new version of the network

  Scenario: Removing a node with what needs it removes its tech nodes and the techs that link it
    Given a project with the Calliope two-region notebook network
    When the modeller removes node "region2" with what needs it
    Then the network holds no tech node "demand_power@region2"
    And the network holds no tech "ac"
    And the network holds tech node "ccgt@region1"
    And the network holds tech "ccgt"
    And the network holds tech "demand_power"
    And the removal makes one new version of the network

  # A rename rewrites every reference to the tech, but not the tech node's name, so the
  # tech node naming rule refuses the save until the tech node is renamed in the same change.
  Scenario: Renaming a tech that has tech nodes is refused on its own
    Given a project with the Calliope two-region notebook network
    When the modeller renames tech "ccgt" to "gas"
    Then the rename is refused because the name of tech node "ccgt@region1" breaks a rule: a TechNode is named tech@node; rename it to "gas@region1"
    And the rename makes no new version of the network

  Scenario: Renaming a tech and its tech node in one change lands
    Given a project with the Calliope two-region notebook network
    When the modeller plans to rename tech "ccgt" to "gas"
    And the modeller plans to rename tech node "ccgt@region1" to "gas@region1"
    And the modeller saves the planned edits as one change
    Then tech node "gas@region1" holds tech as "gas"
    And the network holds no tech "ccgt"
    And the edits make one new version of the network
