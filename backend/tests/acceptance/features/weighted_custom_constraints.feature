Feature: Custom constraints count the hours each snapshot stands for

  Scenario: A PyPSA energy share counts hours by the generators weighting
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the run succeeds
    And the objective is PyPSA's objective for the "varying weightings" network with the "wind share" constraint
    And the constraint "wind share" is binding
    And wind supplies 0.3 of the load, counted by the generators weighting
    And wind does not supply 0.3 of the load, counted by the objective weighting
    And wind does not supply 0.3 of the load, counted with every snapshot weighted 1

  @calliope
  Scenario: A Calliope flow sum counts hours by the timestep weights
    Given a project with the Calliope "national scale" network
    And the network's timestep weights alternate 1 and 5
    And the constraint "csp share" holds sum(TechNode[techs="csp"].flow_out) >= 0.3 * sum(TechNode[techs="demand_power"].flow_in)
    When the modeller solves the network
    Then the run succeeds
    And the constraint "csp share" is binding
    And csp supplies 0.3 of the demand, counted by the timestep weights
    And csp does not supply 0.3 of the demand, counted with every timestep weighted 1
