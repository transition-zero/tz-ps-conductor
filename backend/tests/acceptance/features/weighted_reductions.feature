Feature: Reductions over time count the hours each snapshot stands for

  A derived value can add up, average or count an output attribute over time.
  On a network whose snapshots stand for more than 1 hour, the result counts
  those hours, as the solve and the custom constraints do.

  Scenario: A sum over time of a power is an energy
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(p)" of generator "wind" is the total supply of generator "wind"

  Scenario: A sum over time of an energy times a price is counted once
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(supply * bus.marginal_price)" of generator "wind" is the total revenue of generator "wind"

  Scenario: A count over time gives hours
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "count(p)" of load "demand" is 13 hours

  Scenario: A mean over time of a power counts the hours of each snapshot
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "mean(p)" of load "demand" is PyPSA's mean withdrawal of load "demand"

  Scenario: A share worked out as a derived value agrees with the constraint that set it
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the derived value "sum(Generator[carrier=wind].p) / sum(Load.p)" is 0.3

  Scenario: The total of a power's row is an energy
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the total of the derived value "p" of generator "wind" is the total supply of generator "wind"

  Scenario: The mean over time of an energy is the mean power
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the derived value "mean(supply)" of generator "wind" is PyPSA's mean supply of generator "wind"

  Scenario: The mean bus price over time is PyPSA's time-weighted price
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "mean(marginal_price)" of bus "electricity" is PyPSA's for the "varying weightings" network

  Scenario: An energy and a power cannot be added
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "supply - p" of generator "wind" is refused, because it adds an energy to a power
