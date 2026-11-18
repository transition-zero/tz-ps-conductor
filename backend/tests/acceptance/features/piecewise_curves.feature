Feature: Values that vary with output, as piecewise curves
  A curve gives an attribute a value at each breakpoint of its output, such as a
  conversion efficiency that falls as a plant runs below its rating. The modeller writes a
  curve as breakpoints, each an output and the value there. An attribute that takes a curve
  then holds no single value, and a curve scaled by a rating needs that rating. An
  attribute that takes no curve refuses one, and so does a curve that names one breakpoint
  twice. Breakpoints given out of order are sorted, each value kept with its own
  breakpoint. A file's curves are imported, and a curve that does not rise is warned of
  and left out alone.

  Scenario: An efficiency that varies with output is added as a curve
    Given a project with an empty network
    And the network holds bus "gas"
    And the network holds bus "elec"
    When the modeller adds link "ccgt" from bus "gas" to bus "elec", with a p_nom of 100 and an efficiency curve through 0.0:0.0, 0.5:0.50, 1.0:0.60
    Then link "ccgt" holds an efficiency curve through 0.0:0.0, 0.5:0.5, 1.0:0.6
    And link "ccgt" holds no single efficiency

  Scenario Outline: A curve on the <attribute> of a <component_type> is refused
    Given a project with an empty network
    And the network holds bus "gas"
    When the modeller adds <added>, with a <attribute> curve through 0.0:0.0, 1.0:1.0
    Then the addition is refused because the <attribute> of <component_type> "candidate" takes no curve
    And the network holds no <component_type> "candidate"

    Examples:
      | added                                | component_type | attribute |
      | generator "candidate" on bus "gas"   | generator      | p_max_pu  |
      | bus "candidate"                      | bus            | v_nom     |

  Scenario: A curve that names a breakpoint twice is refused
    Given a project with an empty network
    And the network holds bus "gas"
    When the modeller adds generator "wind" on bus "gas", with a capital_cost curve through 0:0.0, 0.0:9.0, 500:4.0
    Then the addition is refused because the capital_cost curve of generator "wind" names a breakpoint twice
    And the network holds no generator "wind"

  # The values fall as the breakpoints rise, so sorting the breakpoints and the values
  # apart gives a different curve from keeping each value with its breakpoint.
  Scenario: A curve given out of order is sorted, each value kept with its breakpoint
    Given a project with an empty network
    And the network holds bus "gas"
    When the modeller adds generator "wind" on bus "gas", with a capital_cost curve through 1.0:30.0, 0.5:75.0, 0.0:0.0
    Then generator "wind" holds a capital_cost curve through 0.0:0.0, 0.5:75.0, 1.0:30.0

  Scenario: An imported curve is the value of its attribute
    Given a project
    And a PyPSA file holding generator "solar" with a marginal_cost curve through 0.0:0.0, 1.0:75.0
    When the modeller imports that file
    Then the imported generator "solar" holds a marginal_cost curve through 0.0:0.0, 1.0:75.0
    And the imported generator "solar" holds no single marginal_cost

  Scenario: Two imported curves of different lengths each keep their own breakpoints
    Given a project
    And a PyPSA file holding generator "solar" with a marginal_cost curve through 0.0:10.0, 1.0:20.0, 2.0:30.0
    And the file also holds generator "wind" with a marginal_cost curve through 0.0:10.0, 1.0:20.0
    When the modeller imports that file
    Then the imported generator "solar" holds a marginal_cost curve through 0.0:10.0, 1.0:20.0, 2.0:30.0
    And the imported generator "wind" holds a marginal_cost curve through 0.0:10.0, 1.0:20.0

  Scenario: An imported curve that does not rise is warned of, and costs only itself
    Given a project
    And a PyPSA file holding generator "solar" with a marginal_cost curve through 0.0:0.0, 1.0:50.0, 0.5:90.0
    And the file also holds generator "wind" with a marginal_cost curve through 0.0:10.0, 1.0:75.0
    When the modeller imports that file
    Then the import warns only that the marginal_cost curve of generator "solar" does not rise
    And the imported generator "wind" holds a marginal_cost curve through 0.0:10.0, 1.0:75.0
    And the imported generator "solar" holds no marginal_cost curve
