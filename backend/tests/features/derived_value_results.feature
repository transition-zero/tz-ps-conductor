# Bound to tests/steps/derived_value_results.py, with wordings from run_measures.py,
# network_derived_values.py, component_updates.py, component_deletes.py, series_patch.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# The two-bus network of run_measures.feature, over "t0" and "t1": wind at north runs at
# its 20 MW, the cheaper gas at north at 20 MW of its 100 MW, and the dearer gas at south
# stays off. Each bus's price is the gas at north's 50.

Feature: Calculate a network's derived values from a solve's results

  Scenario: A per-generator capacity factor comes back by component
    Given a running API against an empty versioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "cf", "expression": "mean(Generator.p, over=time) / Generator.p_nom", "unit": "p.u."}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "cf" is in "p.u." over "components"
    And derived value "cf" holds "gas_north: 0.2, gas_south: 0, wind_north: 1"

  Scenario: A derived value takes the shape its expression gives
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}, {"name": "hourly", "expression": "sum(Generator.p, over=components)"}, {"name": "dispatch", "expression": "Generator[carrier=\"gas\"].p"}, {"name": "gas_north", "expression": "Generator[\"gas_north\"].p"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And the derived values name the timesteps "t0, t1"
    And derived value "total" is the number 80
    And derived value "hourly" is 40 then 40 over time
    And derived value "dispatch" holds "gas_north: 20 then 20, gas_south: 0 then 0" over "components, time"
    And derived value "gas_north" is 20 then 20 over time

  Scenario: A derived value reads measures, and a reference one step away
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "wind_value", "expression": "sum(supply(Generator[carrier=\"wind\"]) * Generator.bus.marginal_price) / sum(supply(Generator[carrier=\"wind\"]))", "unit": "currency/MWh"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "wind_value" is the number 50

  Scenario: A division by zero is a problem of the derived value
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "per_mw", "expression": "Generator.p_nom / mean(Generator.p, over=time)"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "per_mw" has the problem "This divides by zero." from 16 to 17

  Scenario: A run's results are read with the network's latest derived values
    Given a running API against an empty versioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And "generators/gas_south" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 65.0}
    And the derived values of the network are replaced with [{"name": "wind", "expression": "sum(Generator[carrier=\"wind\"].p)"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And the derived values are "wind"
    And derived value "wind" is the number 40

  Scenario: A derived value naming a component the run's version lacks is a gap
    Given a running API against an empty versioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When {"component_type": "Generator", "name": "coal", "bus": "north", "p_nom": 10.0} is posted to "generators" of "acme"/"baseline"
    And the derived values of the network are replaced with [{"name": "coal", "expression": "Generator[\"coal\"].p_nom"}, {"name": "total", "expression": "sum(Generator.p)"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "coal" is a gap
    And derived value "total" is the number 80

  Scenario Outline: A network's results are read with that version's derived values on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And the derived values of the network's results are calculated
    Then the API answers 200
    And the derived values name the version the network is at
    And derived value "total" is the number 80

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A run's results stay readable after a save that keeps them on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the network's current version is remembered
    And the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    And the network is no longer at the version that was remembered
    When the derived values of the run are calculated
    Then the API answers 200
    And derived value "total" is the number 80

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A run whose results an unversioned warehouse's later edit dropped has expired results
    Given a running API against an empty unversioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And "generators/gas_south" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 65.0}
    And the derived values of the run are calculated
    Then the API answers 409
    And the problem is a "results-expired"

  Scenario: A network that was never solved has no derived values to calculate
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the derived values of the network's results are calculated
    Then the API answers 409
    And the problem is a "network-not-solved"

  Scenario: The derived values of a run that does not exist are not found
    Given a running API against an empty warehouse
    When the derived values of run "no-such-run" are calculated
    Then the API answers 404
    And the problem is a "run-not-found"

  Scenario: A total that sums opposite infinities is not a number, and costs no other value
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network with the series change {"generators": {"p_max_pu": {"swing": [1.0, 0.0]}}} and the extra components [{"component_type": "Generator", "name": "swing", "bus": "north", "p_nom": 1.0, "marginal_cost": 500.0, "p_nom_max": "Infinity", "p_max_pu": 1.0}] in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "swing", "expression": "Generator[\"swing\"].p_nom_max * (Generator[\"swing\"].p_max_pu - 0.5)"}, {"name": "total", "expression": "sum(Generator.p)"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "swing" has a total that is not a number
    And derived value "total" is the number 80

  Scenario: Components of different types that share a name stay separate rows
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network with the extra components [{"component_type": "Generator", "name": "north_south", "bus": "north", "p_nom": 7.0, "marginal_cost": 500.0}] in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "capacity", "expression": "sum(optimal_capacity())"}]
    And the derived values of the run are calculated
    Then the API answers 200
    And derived value "capacity" is the number 327

  Scenario: A draft is worked out against a run, and saved nowhere
    Given a running API against an empty versioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And the network's current version is remembered
    And the derived values [{"name": "draft", "expression": "Generator[carrier=\"wind\"].p", "unit": "MWh"}] are drafted against the run
    Then the API answers 200
    And the derived values are "draft"
    And derived value "draft" is in "MWh" over "components, time"
    And derived value "draft" holds "wind_north: 20 then 20" over "components, time"
    And the network is still at the version that was remembered
    When the derived values of the run are calculated
    Then the derived values are "total"

  Scenario Outline: A draft with a problem answers it at its position, as the check does, <case>
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values [{"name": "draft", "expression": "<expression>"}] are drafted against the run
    Then the API answers 200
    And derived value "draft" is refused from <position> to <end> with "<message>"
    When the derived values [{"name": "draft", "expression": "<expression>"}] are checked against the network
    Then the derived values check refuses "<message>" from <position> to <end>

    Examples:
      | case                      | expression            | position | end      | message                                                                    |
      | a comparison              | sum(Generator.p) <= 5 | 17       | 19       | Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`. |
      | a condition outside count | sum(Generator.p > 1)  | 4       | 19      | A condition can be used only inside `count`, `mean` or `where`.            |

  Scenario: A draft that divides by zero is a problem of that draft only
    Given a running API against an empty warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values [{"name": "per_mw", "expression": "Generator.p_nom / mean(Generator.p, over=time)"}, {"name": "total", "expression": "sum(Generator.p)"}] are drafted against the run
    Then the API answers 200
    And derived value "per_mw" has the problem "This divides by zero." from 16 to 17
    And derived value "total" is the number 80

  Scenario Outline: A draft is worked out against a run after a save that kept its results on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the network's current version is remembered
    And the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    And the network is no longer at the version that was remembered
    When the derived values [{"name": "draft", "expression": "sum(Generator.p)"}] are drafted against the run
    Then the API answers 200
    And derived value "draft" is the number 80

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A draft reads the run's stored measures after a save that kept them on an unversioned warehouse
    Given a running API against an empty unversioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the network's current version is remembered
    And the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    Then the API answers 200
    And the network is no longer at the version that was remembered
    When the derived values [{"name": "supplied", "expression": "sum(supply(Generator))"}] are drafted against the run
    Then the API answers 200
    And derived value "supplied" is the number 80

  Scenario: A draft against a run whose results the warehouse no longer keeps is refused as a read is
    Given a running API against an empty unversioned warehouse
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values of the network are replaced with [{"name": "total", "expression": "sum(Generator.p)"}]
    And "generators/gas_south" of "acme"/"baseline" is updated in a batch with {"marginal_cost": 65.0}
    And the derived values [{"name": "total", "expression": "sum(Generator.p)"}] are drafted against the run
    Then the API answers 409
    And the problem is a "results-expired"

  Scenario: A draft against a run that does not exist is not found
    Given a running API against an empty warehouse
    When the derived values [{"name": "total", "expression": "sum(Generator.p)"}] are drafted against run "no-such-run"
    Then the API answers 404
    And the problem is a "run-not-found"

  Scenario Outline: A draft is live while the network holds at most the limits of values and components, <case>
    Given a running API against an empty versioned warehouse whose live evaluation takes at most <values> values and <components> components
    And a succeeded run of the two-bus network in "acme"/"baseline"
    When the derived values [{"name": "total", "expression": "sum(Generator.p)"}] are drafted against the run
    Then the API answers 200
    And the drafts are <liveness>

    Examples:
      | case                          | values  | components | liveness |
      | at both limits                | 16      | 8          | live     |
      | above the values limit        | 15      | 8          | not live |
      | above the components limit    | 1000000 | 7          | not live |
