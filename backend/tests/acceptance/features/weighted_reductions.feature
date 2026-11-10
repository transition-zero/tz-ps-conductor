Feature: Reductions over time count the hours each snapshot stands for

  A derived value can add up, average or count an output attribute over time.
  On a network whose snapshots stand for more than 1 hour, the result counts
  those hours, as the solve and the custom constraints do. Money, opex and revenue,
  counts the hours of the objective weighting and every other value the hours of the
  generators weighting, as PyPSA's statistics do. A bus's load-weighted price is
  PyPSA's: each snapshot's price weighted by the objective weighting and by all that
  the bus withdraws.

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

  Scenario: A mean over time of revenue counts the objective weighting
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "mean(revenue)" of generator "gas" is PyPSA's mean revenue of generator "gas"

  Scenario: A mean over time of opex counts each start-up and shut-down once
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "mean(opex)" of generator "gas" is PyPSA's mean opex of generator "gas"

  Scenario: A mean over time of a committable link's opex counts each start-up and shut-down once
    Given a project with the "committable link" network
    When the modeller solves the network
    Then the derived value "mean(opex)" of link "turbine" is PyPSA's mean opex of link "turbine"

  Scenario Outline: A bus's load-weighted price is PyPSA's load-weighted price
    Given a project with the "<network>" network
    When the modeller solves the network
    Then the derived value "load_weighted_price" of bus "electricity" is PyPSA's for the "<network>" network

    Examples:
      | network            |
      | varying weightings |
      | unequal weightings |

  Scenario: A count over time of money gives the hours of the objective weighting
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "count(revenue)" of generator "gas" is 16 hours
    And the derived value "count(p)" of generator "gas" is 24 hours

  Scenario: An energy and a power cannot be added
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "supply - p" of generator "wind" is refused, because it adds an energy to a power
