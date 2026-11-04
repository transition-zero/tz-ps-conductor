# Bound to tests/steps/calliope_validation.py and run by tests/test_features.py. "validate()
# runs" is network_validation's step.

@calliope
Feature: Checking a Calliope network as a whole

  Some of Calliope's rules are about the network as a whole: at most one Global, named global,
  TechNodes named tech@node, transmission links, the dimensions custom maths declares,
  and one set of dimensions and one level per family. validate() reports every problem
  in one error, and save and solve call it first.

  Scenario Outline: validate() reports a TechNode naming a missing Tech, and save and solve refuse it
    Given a Calliope Network in Python holding TechNode "ccgt@region1" whose tech "ccgt" does not exist
    When <operation> is called
    Then InvalidNetworkValuesError names "ccgt@region1", "tech" and "ccgt"
    And no version is written and no run is submitted

    Examples:
      | operation  |
      | validate() |
      | save()     |
      | solve()    |

  Scenario Outline: a Tech that breaks the link rule is reported
    Given a Calliope network with Nodes "region1" and "region2"
    When validate() runs with Tech "t" holding <attributes>
    Then the error names Tech "t" and <attribute>

    Examples:
      | attributes                                                | attribute                   |
      | base_tech "transmission", link_from "region1"             | link_to                     |
      | base_tech "transmission", link_from and link_to "region1" | link_to                     |
      | base_tech "supply", link_from "region1"                   | link_from                   |
      | base_tech "supply", "flow_cap_max[nodes=region1]" 10.0    | flow_cap_max[nodes=region1] |

  Scenario: a network with no Global passes
    Given a Calliope network with Nodes "region1" and "region2"
    When validate() runs
    Then no problem is reported

  Scenario Outline: a malformed Global math or an undeclared dimension is reported
    Given a Calliope network whose Global has math <math>
    And a Tech "ccgt" holding <attribute>
    When validate() runs
    Then the error names <named>

    Examples:
      | math            | attribute                       | named                           |
      | "not: [valid"   | flow_cap_max 10.0               | global "math"                   |
      | "- a list"      | flow_cap_max 10.0               | global "math"                   |
      | "my_file: null" | flow_cap_max 10.0               | global "math" and "my_file"     |
      | "milp: null"    | "flow_cap_max[zone=north]" 10.0 | ccgt "flow_cap_max[zone=north]" |

  Scenario: one family named with two sets of dimensions on one tech is reported
    Given Tech "ccgt" with flow_cap_max 100 and TechNode "ccgt@region1" with "flow_cap_max[carriers=power]" 50
    When validate() runs
    Then the error names "ccgt" "flow_cap_max" and "ccgt@region1" "flow_cap_max[carriers=power]"

  Scenario: one family at different labels of the same dimension passes
    Given Tech "ccgt" with "flow_cap_max[carriers=power]" 100 and TechNode "ccgt@region1" with "flow_cap_max[carriers=heat]" 50
    When validate() runs
    Then no problem is reported

  Scenario Outline: one family held at two levels is reported
    Given flow_cap_max is <first> and <second>
    When validate() runs
    Then the error names family "flow_cap_max", <first component> and <second component>

    Examples:
      | first                | second                        | first component | second component |
      | 100 on Global        | 50 on Tech "ccgt"             | global          | ccgt             |
      | 70 on Node "region1" | 50 on Tech "ccgt"             | region1         | ccgt             |
      | 70 on Node "region1" | 30 on TechNode "ccgt@region1" | region1         | ccgt@region1     |

  Scenario: Problems from several Calliope rules are reported in one error
    Given a Calliope network that breaks five whole-network checks once each
    When validate() runs
    Then one InvalidNetworkValuesError holds exactly five problems, one per rule
