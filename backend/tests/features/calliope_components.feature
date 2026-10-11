# Bound to tests/steps/calliope_components.py and run by tests/test_features.py. The
# framework listing's Then step is framework_description's.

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

  Scenario Outline: R1: a value of a kind the registry does not allow is refused
    Given a Calliope network
    When a client writes Tech "ccgt" with base_tech "supply" and <attribute> = <value>
    Then the response is 422 with problem type "invalid-component-attributes" naming <attribute>

    Examples:
      | attribute                     | value     |
      | flow_cap_max                  | "lots"    |
      | base_tech                     | "nuclear" |
      | carrier_out[carriers=power]   | 3         |

  # The spec's first row puts base_tech's series on the TechNode. base_tech is declared
  # on Tech alone, and a series on an attribute a type does not declare is stored
  # for every framework (is_writable_outside_a_solve), so the row writes it on the Tech.
  Scenario Outline: R2: a series on a family that takes none, or of the wrong length, is refused
    Given a Calliope network with 48 timesteps and TechNode "ccgt@region1"
    When a client PUTs a <length>-value series on the series item "<token>"/"<attribute>"/"<component>"
    Then the response is 422 with problem type "invalid-uploaded-series" naming "<attribute>"

    Examples:
      | token      | attribute      | component    | length |
      | techs      | base_tech      | ccgt         | 48     |
      | tech_nodes | source_use_max | ccgt@region1 | 47     |

  Scenario Outline: R3: a bracketed name that breaks the naming rules is refused at write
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
