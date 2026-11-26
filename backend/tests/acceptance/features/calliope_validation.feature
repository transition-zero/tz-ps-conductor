Feature: Refusing a Calliope network that breaks a rule about the network as a whole
  Some of Calliope's rules are about the network as a whole: at most one Global, named
  "global"; tech nodes named tech@node; the transmission links; the dimensions the custom
  maths declares; and one set of dimensions and one level for each family. A save refuses
  a network that breaks any of them, names every problem in one refusal, and saves
  nothing. A solve makes the same check first.

  # A tech the modeller adds is a supply tech unless the scenario names its base_tech, and
  # a tech node names the tech and the node its name joins.

  # Only the library holds a change that is not saved yet, and solves it.
  @python_only
  Scenario: A solve of a network with a tech node naming a tech the network does not hold is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    When the modeller adds tech node "ccgt@region1" to the network object and solves it
    Then the solve is refused because tech node "ccgt@region1" names tech "ccgt", which the network does not hold
    And the solve makes no new version of the network
    And the network is not run

  Scenario Outline: A tech that breaks the link rule is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    And the network holds node "region2"
    When the modeller adds tech "t" holding <holdings>
    Then the addition is refused because the <attribute> of tech "t" breaks a rule: <message>
    And the addition makes no new version of the network

    Examples:
      | holdings                                                            | attribute                   | message                                                                                    |
      | base_tech "transmission" and link_from "region1"                    | link_to                     | a transmission tech sets link_from and link_to; "t" sets no link_to                        |
      | base_tech "transmission", link_from "region1" and link_to "region1" | link_to                     | link_to names "region1", as link_from does; a transmission tech links two different nodes  |
      | link_from "region1"                                                 | link_from                   | only a transmission tech sets link_from; "t" is a 'supply' tech                            |
      | flow_cap_max[nodes=region1] 10                                      | flow_cap_max[nodes=region1] | a Tech input may not name "nodes"; a value at one node belongs on that node's TechNode     |

  Scenario: A network with no global is saved
    Given a project with an empty Calliope network
    When the modeller adds node "region1"
    Then the addition makes one new version of the network

  Scenario Outline: A global math that is not valid, or a dimension no maths declares, is refused
    Given a project with an empty Calliope network
    When the modeller plans to add global "global" holding math "<math>"
    And the modeller plans to add tech "ccgt" holding <holding>
    And the modeller saves the planned edits as one change
    Then the edits are refused because the <attribute> of <component> breaks a rule: <message>
    And the edits make no new version of the network

    Examples:
      | math          | holding                     | component       | attribute                | message                                                                                                                                            |
      | not: [valid   | flow_cap_max 10             | global "global" | math                     | is not valid YAML: while parsing a flow sequence                                                                                                   |
      | - a list      | flow_cap_max 10             | global "global" | math                     | is a mapping from a maths name to that file's content, or to null                                                                                  |
      | my_file: null | flow_cap_max 10             | global "global" | math                     | sets "my_file" to null, which applies a built-in maths file, but none is named so; the built-in files are base, milp, operate, spores, storage_inter_cluster |
      | milp: null    | flow_cap_max[zone=north] 10 | tech "ccgt"     | flow_cap_max[zone=north] | names the dimension "zone", which no maths declares; declare it under dimensions in the Global's math                                             |

  Scenario: One family named with two sets of dimensions on one tech is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    When the modeller plans to add tech "ccgt" holding flow_cap_max 100
    And the modeller plans to add tech node "ccgt@region1" holding flow_cap_max[carriers=power] 50
    And the modeller saves the planned edits as one change
    Then the edits are refused because the flow_cap_max[carriers=power] of tech node "ccgt@region1" breaks a rule: "flow_cap_max" names the dimensions "carriers" here, but Tech "ccgt" holds "flow_cap_max"; one tech names one set of dimensions per family across its Tech and TechNodes

  Scenario: One family at different labels of the same dimension is saved
    Given a project with an empty Calliope network
    And the network holds node "region1"
    When the modeller plans to add tech "ccgt" holding flow_cap_max[carriers=power] 100
    And the modeller plans to add tech node "ccgt@region1" holding flow_cap_max[carriers=heat] 50
    And the modeller saves the planned edits as one change
    Then the edits make one new version of the network

  Scenario Outline: One family held at two levels is refused
    Given a project with an empty Calliope network
    And the network holds node "region1"
    And the network holds tech "ccgt"
    When the modeller plans to <first>
    And the modeller plans to <second>
    And the modeller saves the planned edits as one change
    Then the edits are refused because the flow_cap_max of <component> breaks a rule: <message>

    Examples:
      | first                                            | second                                             | component                | message                                                                                                                                         |
      | add global "global" holding flow_cap_max 100     | change tech "ccgt" to hold flow_cap_max 50         | tech "ccgt"              | "flow_cap_max" is held at more than one level, here and on Global "global"; a family is held on the Global, on Nodes, or on Techs and their TechNodes |
      | change node "region1" to hold flow_cap_max 70    | change tech "ccgt" to hold flow_cap_max 50         | tech "ccgt"              | "flow_cap_max" is held at more than one level, here and on Node "region1"; a family is held on the Global, on Nodes, or on Techs and their TechNodes  |
      | change node "region1" to hold flow_cap_max 70    | add tech node "ccgt@region1" holding flow_cap_max 30 | tech node "ccgt@region1" | "flow_cap_max" is held at more than one level, here and on Node "region1"; a family is held on the Global, on Nodes, or on Techs and their TechNodes  |

  Scenario: Problems from several of Calliope's rules are named in one refusal
    Given a project with an empty Calliope network
    When the modeller plans to add global "settings"
    And the modeller plans to add node "region1" holding flow_out_eff 0.9
    And the modeller plans to add tech "ccgt" holding flow_cap_max 100 and flow_out_eff 0.5
    And the modeller plans to add tech node "ccgt-region1" of tech "ccgt" at node "region1" holding flow_cap_max[carriers=power] 50
    And the modeller plans to add tech "demand" holding base_tech "demand" and link_from "region1"
    And the modeller saves the planned edits as one change
    Then the edits are refused, breaking these rules
      | component                | attribute                   | message                                                                                                                                                       |
      | global "settings"        | name                        | a network holds at most one Global, named "global"; rename it to "global" or remove it                                                                        |
      | tech "ccgt"              | flow_out_eff                | "flow_out_eff" is held at more than one level, here and on Node "region1"; a family is held on the Global, on Nodes, or on Techs and their TechNodes           |
      | tech "demand"            | link_from                   | only a transmission tech sets link_from; "demand" is a 'demand' tech                                                                                          |
      | tech node "ccgt-region1" | flow_cap_max[carriers=power] | "flow_cap_max" names the dimensions "carriers" here, but Tech "ccgt" holds "flow_cap_max"; one tech names one set of dimensions per family across its Tech and TechNodes |
      | tech node "ccgt-region1" | name                        | a TechNode is named tech@node; rename it to "ccgt@region1"                                                                                                    |
    And the edits make no new version of the network
