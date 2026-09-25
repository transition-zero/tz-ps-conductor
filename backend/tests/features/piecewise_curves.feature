Feature: Piecewise conversion curves

  Scenario: An efficiency that varies with output is written as a curve
    Given a PyPSA network with buses "gas" and "elec"
    When a link "ccgt" is attached with an efficiency curve of "0.0:0.0, 0.5:0.50, 1.0:0.60"
    Then "ccgt" is attached
    And its efficiency is held as a curve through "0.0:0.0, 0.5:0.50, 1.0:0.60"
    And its efficiency holds no single value

  Scenario Outline: A curve written to <attribute> is refused
    Given a PyPSA network with buses "gas" and "elec"
    When a <component> is attached with a <attribute> curve of "0.0:0.0, 1.0:1.0"
    Then the attach is refused as an attribute that takes no curve
    And the refusal names the curve attribute "<attribute>"

    Examples:
      | component | attribute |
      | generator | p_max_pu  |
      | bus       | v_nom     |

  Scenario: A breakpoint written twice is refused
    Given a PyPSA network with buses "gas" and "elec"
    When a generator "wind" is attached with a capital_cost curve of "0:0.0, 0.0:9.0, 500:4.0"
    Then the attach is refused as a breakpoint written twice
    And the refusal names the curve attribute "capital_cost"

  Scenario: A single value written over a curve is refused
    Given a PyPSA network with buses "gas" and "elec"
    And a link "ccgt" already attached with an efficiency curve
    When a single efficiency of 0.6 is written to it
    Then the write is refused because the attribute already holds a curve
    And its efficiency is still the curve it held

  Scenario: An imported curve is the attribute's value, not its default
    Given a NetCDF file written by PyPSA whose generator "solar" carries a marginal_cost curve
    When the curve file is passed to the file-import entrypoint
    Then "solar" holds the marginal_cost curve it was given
    And "solar" reports no single marginal_cost

  Scenario: Two curves of different lengths each keep their own breakpoints
    Given a NetCDF file written by PyPSA whose generator "solar" carries a marginal_cost curve of 3 breakpoints
    And whose generator "wind" carries a marginal_cost curve of 2 breakpoints
    When the curve file is passed to the file-import entrypoint
    Then "solar" holds a marginal_cost curve of 3 breakpoints
    And "wind" holds a marginal_cost curve of 2 breakpoints

  # The y values fall as x rises, so sorting x and y independently gives a different
  # answer from keeping each y with its x. A rising curve cannot tell the two apart.
  Scenario: A curve given out of order is sorted and keeps its pairing
    Given a PyPSA network with buses "gas" and "elec"
    When a generator "wind" is attached with a capital_cost curve of "1.0:30.0, 0.5:75.0, 0.0:0.0"
    Then "wind" is attached
    And its capital_cost is held as a curve through "0.0:0.0, 0.5:75.0, 1.0:30.0"

  Scenario: A per-timestep series written over a curve is refused
    Given a PyPSA network with buses "gas" and "elec"
    And it has 3 timesteps
    And a link "ccgt" already attached with an efficiency curve
    When a per-timestep efficiency is written to it
    Then the write is refused because the attribute already holds a curve
    And its efficiency is still the curve it held

  Scenario: A curve the framework refuses is reported and costs only itself
    Given a NetCDF file written by PyPSA whose generator "solar" carries a marginal_cost curve that does not rise
    And whose generator "wind" carries a marginal_cost curve that does
    When the curve file is passed to the file-import entrypoint
    Then "wind" holds the marginal_cost curve it was given
    And "solar" holds no marginal_cost curve
    And the import reports "solar" and the rule its curve broke
