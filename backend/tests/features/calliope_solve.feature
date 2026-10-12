Feature: Solving a Calliope network with HiGHS
  A Calliope network solves through the same run endpoints as a PyPSA network, and its
  results read back on the components and in the solved version's metadata.

  Scenario Outline: An example solves over HTTP to the direct Calliope objective
    Given the Calliope example "<example>" imported and saved
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And its objective equals a direct Calliope 0.7.0 HiGHS solve of the same file to 1e-6 relative
    And every result it reads back equals the direct solve's to 1e-6 relative
    And each TechNode reads back flow_cap and a flow_out series for every carrier its Tech holds true in carrier_out

    Examples:
      | example        |
      | national_scale |
      | urban_scale    |

  Scenario Outline: A network level output reads back from the solved version's metadata
    Given the notebook network with its demand as a series, <global>
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And "total_levelised_cost[carriers=power,costs=monetary]" is a numeric metadata entry of the solved version
    And the run result lists "total_levelised_cost[carriers=power,costs=monetary]" as a run attribute
    And no component was added by the solve

    Examples:
      | global                                |
      | as the two-region notebook builds it  |
      | built without its Global              |

  Scenario: A transmission link's per node outputs read back under each end's name
    Given the Calliope example "transmission_only_outputs" imported and saved, with link "link" from region1 to region2
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    And Tech "link" reads back "flow_out[carriers=power,nodes=region1]" and "flow_out[carriers=power,nodes=region2]" with different values
    And every output of Tech "link" naming nodes names region1 or region2

  Scenario Outline: ensure_feasibility decides whether excess demand fails or reports unmet demand
    Given the notebook network with its demand as a series, with ccgt flow_cap_max 500 against a demand of 1000
    And Global ensure_feasibility <setting>
    When a client submits a run for the Calliope network and polls it to completion
    Then <outcome>

    Examples:
      | setting | outcome                                                                                                           |
      | false   | the Calliope run fails with failure reason "infeasible"                                                           |
      | true    | the Calliope run succeeds and Node "region2" reads back an "unmet_demand[carriers=power]" series with a value above 0 |

  Scenario: An unknown run parameter fails a Calliope run, naming it
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When a run is submitted for the Calliope network with params {"solver_option": {}} and polled to completion
    Then the Calliope run fails with failure reason "solver_error"
    And the run's error names "solver_option"

  Scenario: A HiGHS option that writes a file fails a Calliope run, naming it
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When a run is submitted for the Calliope network with params {"solver_options": {"log_file": "highs.log"}} and polled to completion
    Then the Calliope run fails with failure reason "solver_error"
    And the run's error names "log_file"
