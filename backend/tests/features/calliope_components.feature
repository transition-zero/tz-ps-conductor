# Bound to tests/steps/calliope_components.py and run by tests/test_features.py. The
# framework listing's Then step is framework_description's.

@calliope
Feature: Building a Calliope network over HTTP

  Calliope joins as a second framework with four component types, Global, Node, Tech
  and TechNode. A value Calliope indexes over carriers or costs is one attribute named
  family[dimension=label,...], and each write refuses a name or a value the registry
  does not allow, naming the attribute.

  Scenario: Calliope is listed among the installed frameworks at its version
    Given a deployment with the calliope extra installed
    When a client lists the frameworks
    Then the listing holds framework "Calliope" at version "0.7.0"

  Scenario: Calliope's four component types are listed
    When a client gets /frameworks/calliope/component-types
    Then the response lists Global, Node, TechNode and Tech, in url token order (globals, nodes, tech_nodes, techs)

  Scenario: Calliope's nodes, techs and tech nodes are always listed, and its globals only on expand
    When a client gets /frameworks/calliope/component-types
    Then listed type "nodes" is drawn as "node" at rank 10, listed "always"
    And listed type "techs" is drawn as "technology" at rank 20, listed "always"
    And listed type "tech_nodes" is drawn as "technology" at rank 30, listed "always"
    And listed type "globals" is drawn as "constraint" at rank 40, listed "on_expand"

  Scenario: Every Calliope component type is listed in a section, sections and types in a stable order
    When a client gets /frameworks/calliope/component-types
    Then the listed types fall in these sections, in this order
      | section      | types             |
      | nodes        | nodes             |
      | technologies | techs, tech_nodes |
      | network      | globals           |

  Scenario: An empty Calliope network is created and passes the check
    Given a project
    When a client creates a network with framework "calliope" and no components
    Then the response is 201
    And validate() on the stored network reports no problem

  Scenario: The notebook network is built over HTTP one component per request
    Given an empty Calliope network with 48 hourly timesteps
    When a client writes Global, region1, region2, ccgt, demand_power, ac, ccgt@region1 and demand_power@region2 in that order, one request each
    Then every request succeeds
    And the network holds a Tech "ac" with base_tech "transmission" and no TechNode whose tech is "ac"

  Scenario: A bracketed cost and a TechNode series are written over HTTP
    Given a Calliope network with Node "region1" and 48 timesteps
    When a client writes Tech "ccgt" with base_tech "supply" and "cost_flow_cap[costs=monetary]" 750.0
    And a client writes TechNode "ccgt@region1" with a 48-value series on "source_use_max"
    Then both requests succeed
    And reading "ccgt" answers "cost_flow_cap[costs=monetary]" 750.0

  Scenario Outline: a value of a kind the registry does not allow is refused
    Given a Calliope network
    When a client writes Tech "ccgt" with base_tech "supply" and <attribute> = <value>
    Then the response is 422 with problem type "invalid-component-attributes" naming <attribute>

    Examples:
      | attribute                     | value     |
      | flow_cap_max                  | "lots"    |
      | base_tech                     | "nuclear" |
      | carrier_out[carriers=power]   | 3         |

  # base_tech is declared on Tech alone, and a series on an attribute a type does not
  # declare is stored for every framework (is_writable_outside_a_solve), so the base_tech
  # row writes its series on the Tech.
  Scenario Outline: a series on a family that takes none, or of the wrong length, is refused
    Given a Calliope network with 48 timesteps and TechNode "ccgt@region1"
    When a client PUTs a <length>-value series on the series item "<token>"/"<attribute>"/"<component>"
    Then the response is 422 with problem type "invalid-uploaded-series" naming "<attribute>"

    Examples:
      | token      | attribute      | component    | length |
      | techs      | base_tech      | ccgt         | 48     |
      | tech_nodes | source_use_max | ccgt@region1 | 47     |

  Scenario Outline: a bracketed name that breaks the naming rules is refused at write
    Given a Calliope network
    When a client writes <type> "<name>" with "<attribute>" = 1.0
    Then the response is 422 with problem type "invalid-component-attributes" naming "<attribute>"
    And the problem detail says <reason>

    Examples:
      | type     | name          | attribute                                            | reason                                                        |
      | Tech     | ccgt          | made_up[carriers=power]                              | no declared family                                            |
      | Tech     | ccgt          | cost_flow_cap[costs=monetary,carriers=power]         | the canonical spelling "cost_flow_cap[carriers=power,costs=monetary]" |
      | Tech     | ccgt          | flow_cap_max[carriers=power,hv]                      | the label grammar                                             |
      | Tech     | ccgt          | flow_cap_max[techs=ccgt]                             | "techs" may not be named on Tech                              |
      | TechNode | ccgt@region1  | flow_cap_max[nodes=region1]                          | "nodes" may not be named on TechNode                          |
      | Node     | region1       | available_area[timesteps=2005-01-01]                 | "timesteps" may not be named                                  |

  # JSON's true would otherwise reach a number field, which reads it as 1.0.
  Scenario: A boolean on a family member is refused as on its base
    Given a Calliope network
    When a client writes Tech "ccgt" with base_tech "supply" and cost_flow_cap[costs=monetary] = true
    Then the response is 422 with problem type "invalid-component-attributes" naming cost_flow_cap[costs=monetary]
    And the problem detail says a boolean is not a number

  Scenario Outline: a Global not named "global" is refused
    Given a Calliope network holding <globals>
    When a client writes Global "settings"
    Then the response is 422 with problem type "invalid-network-values" located at "Global.settings.name"
    And no version is written

    Examples:
      | globals         |
      | no Global       |
      | Global "global" |

  # The naming rule is about the component as a whole, so it is located at name. The
  # transmission rule is about the tech the TechNode names, so it is located at tech.
  Scenario Outline: a TechNode that breaks the naming or transmission rule is refused
    Given a Calliope network with Nodes "region1" and "region2", supply Tech "ccgt" and transmission Tech "ac" from "region1" to "region2"
    When a client writes TechNode "<name>" with tech "<tech>" and node "region1"
    Then the response is 422 with problem type "invalid-network-values" located at "<location>"

    Examples:
      | name         | tech | location                   |
      | ccgt-region1 | ccgt | TechNode.ccgt-region1.name |
      | ac@region1   | ac   | TechNode.ac@region1.tech   |

  Scenario: A TechNode naming a missing Tech is refused over HTTP
    Given a Calliope network with Node "region1" and no Tech
    When a client writes TechNode "ccgt@region1" with tech "ccgt" and node "region1"
    Then the response is 422 with problem type "invalid-network-values" located at "TechNode.ccgt@region1.tech"
    And that problem's message names "ccgt"

  Scenario: An update on Global changes a setting
    Given a Calliope network with Global "global" holding ensure_feasibility false
    When a client updates globals/global with ensure_feasibility true
    Then the response is 200
    And the new version's Global holds ensure_feasibility true

  Scenario: Deleting a Node with cascade removes its TechNodes and the links that name it
    Given the notebook network
    When a client deletes nodes/region2 with cascade=true
    Then the new version holds no "demand_power@region2" and no Tech "ac"
    And it holds "ccgt@region1", "ccgt" and "demand_power"
    And validate() reports no problem

  # A rename rewrites every reference to the Tech but not the TechNode's name, so
  # the TechNode naming check refuses the save until the TechNode is renamed in the same batch.
  Scenario Outline: Renaming a Tech that has TechNodes is refused unless its TechNodes are renamed with it
    Given the notebook network
    When a client renames Tech "ccgt" to "gas" <how>
    Then the response is <status>

    Examples:
      | how                                                                  | status                                                                |
      | on its own                                                           | 422 "invalid-network-values" located at "TechNode.ccgt@region1.name" |
      | with "ccgt@region1" renamed to "gas@region1" in one components:batch | 200, and the new version holds "gas@region1" with tech "gas"          |
