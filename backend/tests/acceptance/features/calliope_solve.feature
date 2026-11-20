Feature: Calliope solves a network, and its results read back
  A Calliope network solves through the same runs as a PyPSA network. Its outputs read back
  on its components, and an output of the whole network reads back as a number. A solve
  adds no component. A run parameter Calliope does not take, or a solver option that would
  write a file, is refused when the run is submitted.

  # The "national scale" and "urban scale" networks are Calliope's own examples, read from
  # their files. The "transmission only" network is a Calliope example whose transmission
  # tech "link" carries power between node "region1" and node "region2".
  #
  # The two-region notebook network holds global "global"; nodes "region1" and "region2";
  # supply tech "ccgt", at region1 as tech node "ccgt@region1"; demand tech "demand_power",
  # at region2 as tech node "demand_power@region2", with a demand of 1000 in each of 48
  # hourly snapshots; and transmission tech "ac" from region1 to region2.

  @calliope
  Scenario Outline: An example solves to the objective Calliope finds for it: <example>
    Given a project with the Calliope "<example>" network
    When the modeller solves the network
    Then the run succeeds
    And the objective is Calliope's objective for the "<example>" network

    Examples:
      | example        |
      | national scale |
      | urban scale    |

  @calliope
  Scenario: An output of the whole network reads back as a number, and the solve adds no component
    Given a project with the Calliope two-region notebook network
    When the modeller solves the network
    Then the run succeeds
    And the run reports "total_levelised_cost[carriers=power,costs=monetary]" for the whole network
    And the solve adds no component to the network

  @calliope
  Scenario: A network without a global solves, and the solve adds no global
    Given a project with the Calliope two-region notebook network without its global
    When the modeller solves the network
    Then the run succeeds
    And the run reports "total_levelised_cost[carriers=power,costs=monetary]" for the whole network
    And the solve adds no component to the network

  @calliope
  Scenario: A transmission tech's outputs at each node read back under that node's name
    Given a project with the Calliope "transmission only" network
    When the modeller solves the network
    Then the run succeeds
    And tech "link" reports different values for "flow_out[carriers=power,nodes=region1]" and "flow_out[carriers=power,nodes=region2]"
    And the outputs of tech "link" that name a node name only "region1" and "region2"

  @calliope
  Scenario: Demand the network cannot meet fails the run when the global does not ensure feasibility
    Given a project with the Calliope two-region notebook network
    And the network's tech node "ccgt@region1" has a flow_cap_max of 500
    And the network's global "global" holds an ensure_feasibility of false
    When the modeller solves the network
    Then the run fails because the network is infeasible

  @calliope
  Scenario: Demand the network cannot meet is reported as unmet when the global ensures feasibility
    Given a project with the Calliope two-region notebook network
    And the network's tech node "ccgt@region1" has a flow_cap_max of 500
    And the network's global "global" holds an ensure_feasibility of true
    When the modeller solves the network
    Then the run succeeds
    And node "region2" reports an "unmet_demand[carriers=power]" above 0 in some snapshot

  Scenario: A run parameter Calliope does not take is refused, naming it
    Given a project with the Calliope two-region notebook network
    When the modeller submits a run with solve option "solver_option" set to true
    Then the run is refused because the solve options are not valid at "solver_option"

  Scenario: A HiGHS option that writes a file is refused, naming it
    Given a project with the Calliope two-region notebook network
    When the modeller submits a run with solve option "solver_options.log_file" set to "highs.log"
    Then the run is refused because the solve options are not valid at "solver_options.log_file"
