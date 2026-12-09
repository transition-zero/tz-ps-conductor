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

  @calliope @python_only
  Scenario: A Calliope network refuses timestep weights other than 1
    Given a project with the Calliope "national scale" network
    When the modeller sets the network's timestep weights to alternate 1 and 5
    Then the change is refused because a Calliope network weighs every timestep 1
