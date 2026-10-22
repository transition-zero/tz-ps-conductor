# Bound to tests/steps/network_validation.py and run by tests/test_features.py.

Feature: Network.validate() lists every consistency problem

  Scenario: A consistent network passes the check
    Given a PyPSA network "n" with 3 timesteps
    And it holds Bus "seville"
    And it holds Load "demand" with bus="seville"
    And it holds Generator "grid" with bus="seville", p_nom=100.0
    When validate() runs
    Then the call raises nothing

  Scenario: A reference to a component that does not exist is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Generator "wind" with bus="ghost"
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds a problem located at "Generator.wind.bus" whose message names "ghost"

  Scenario: A series of the wrong length is reported
    Given a PyPSA document with the timesteps "t0", "t1" and "t2"
    And the document holds Bus "a"
    And the document holds Generator "solar" with bus="a", p_max_pu=[0.1, 0.4]
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds a problem located at "Generator.solar.p_max_pu" whose message names "2 values" and "3 timesteps"

  Scenario: A value kind the framework contradicts is reported
    Given a PyPSA document with 2 timesteps
    And the document holds Bus "a"
    And the document holds Generator "g" with bus="a"
    And the document's Generator "g" holds p_nom as a series of [1.0, 2.0]
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds a problem located at "Generator.g.p_nom"

  Scenario: The curve rules are part of the check
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Generator "coal" with bus="a", p_nom=100.0
    And Generator "coal" has a marginal_cost curve through ("0", 0.0) and ("0.5", 50.0)
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds a problem located at "Generator.coal.marginal_cost"

  Scenario: Every problem is named in one error
    Given a PyPSA document with the timesteps "t0", "t1" and "t2"
    And the document holds Bus "a"
    And the document holds Generator "wind" with bus="ghost"
    And the document holds Generator "solar" with bus="a", p_max_pu=[0.1, 0.4]
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 2 problems
    And the problems are located, in this order, at "Generator.solar.p_max_pu" and "Generator.wind.bus"
    And the error holds a problem located at "Generator.solar.p_max_pu" whose message names "2 values" and "3 timesteps"
    And the error holds a problem located at "Generator.wind.bus" whose message names "ghost"

  Scenario Outline: <operation> refuses a network with an unresolved reference
    Given a PyPSA network "n" saved in project "p" at version 1
    And Generator "wind" with bus="ghost" has since been added
    When <operation> runs
    Then the call raises InvalidNetworkValuesError
    And the error holds a problem located at "Generator.wind.bus" whose message names "ghost"
    And network "n" in project "p" still has 1 version
    And no run is submitted

    Examples:
      | operation       |
      | save(title="x") |
      | solve()         |

  Scenario: A loaded network on an unregistered framework is checked for series lengths
    Given a document on framework "stub-fw" with the timesteps "t0", "t1" and "t2"
    And the document holds Generator "g" with p_max_pu=[0.1, 0.4]
    And no framework named "stub-fw" is registered
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.g.p_max_pu" whose message names "2 values" and "3 timesteps"

  Scenario: A loaded network on an unregistered framework is checked for where a curve starts
    Given a document on framework "stub-fw" with 2 timesteps
    And the document holds Generator "g"
    And the document's Generator "g" holds a capital_cost curve through (100.0, 0.0) and (500.0, 4.0)
    And no framework named "stub-fw" is registered
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.g.capital_cost" whose message names "start at 0"

  Scenario: A loaded network on an unregistered framework skips the checks that need a framework
    Given a document on framework "stub-fw" with 2 timesteps
    And the document holds Generator "g" with bus="ghost"
    And the document's Generator "g" holds p_nom as a series of [1.0, 2.0]
    And no framework named "stub-fw" is registered
    And the document is read through parse_model
    When validate() runs
    Then the call raises nothing

  Scenario: A carrier that names no Carrier component is not a problem
    Given a PyPSA network "n" with 3 timesteps
    And it holds Bus "seville"
    And it holds Generator "grid" with bus="seville", carrier="grid", p_nom=100.0
    And it holds no Carrier component
    When validate() runs
    Then the call raises nothing
    And list_unresolved_references() answers one advisory reference, located at "Generator.grid.carrier"

  Scenario: A reference that names a component of another type is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Generator "wind" with bus="a"
    And it holds Generator "solar" with bus="wind"
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.solar.bus" whose message names "wind"

  Scenario: An expanded bus port that names no bus is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Bus "b"
    And it holds Link "l3" with bus0="a", bus1="b", bus2="c"
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Link.l3.bus2" whose message names "c"

  Scenario: An optional reference that is absent is not checked
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds GlobalConstraint "co2" with sense="<=", constant=0.0
    When validate() runs
    Then the call raises nothing
    And list_unresolved_references() answers nothing

  Scenario: Every problem on one curve is listed
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Generator "coal" with bus="a", p_nom=100.0, p_nom_extendable=True
    And Generator "coal" has a marginal_cost curve through ("0.5", 50.0) and ("0.8", 80.0)
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 3 problems, each located at "Generator.coal.marginal_cost"
    And their messages say, in this order, "start at 0", "reach 1" and "must be fixed"

  Scenario: A conversion curve that crosses zero is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Bus "b"
    And it holds Link "ccgt" with bus0="a", bus1="b", p_nom=100.0
    And Link "ccgt" has a efficiency curve through ("0", -0.2) and ("1", 0.6)
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Link.ccgt.efficiency" whose message names "one sign"

  Scenario: A curve scaled by a capacity of zero is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds Generator "coal" with bus="a", p_nom=0.0
    And Generator "coal" has a marginal_cost curve through ("0", 0.0) and ("1", 50.0)
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.coal.marginal_cost" whose message names "must be a positive finite number"

  # An empty reference is skipped, so such a network saves and the solver then refuses it.
  Scenario: An empty required reference is not checked
    Given a PyPSA network "n" with no timesteps
    And it holds Generator "wind" with bus=""
    When validate() runs
    Then the call raises nothing

  Scenario: Every kind of problem is listed in one error
    Given a PyPSA document with the timesteps "t0", "t1" and "t2"
    And the document holds Bus "a"
    And the document holds Generator "wind" with bus="ghost"
    And the document holds Generator "solar" with bus="a", p_max_pu=[0.1, 0.4]
    And the document holds Generator "g" with bus="a"
    And the document's Generator "g" holds p_nom as a series of [1.0, 2.0, 3.0]
    And the document holds Generator "coal" with bus="a", p_nom=100.0
    And the document's Generator "coal" holds a marginal_cost curve through ("0", 0.0) and ("0.5", 50.0)
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 4 problems
    And the problems are located, in this order, at "Generator.coal.marginal_cost", "Generator.g.p_nom", "Generator.solar.p_max_pu" and "Generator.wind.bus"

  Scenario: An advisory reference that names nothing does not make the network invalid
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "a"
    And it holds GlobalConstraint "co2" with sense="<=", constant=0.0, bus="nowhere"
    When validate() runs
    Then the call raises nothing
    And list_unresolved_references() answers one advisory reference, located at "GlobalConstraint.co2.bus"

  Scenario: A line type that names a standard type the framework ships passes the check
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "x"
    And it holds Bus "y"
    And it holds Line "l" with bus0="x", bus1="y", type="Al/St 240/40 2-bundle 220.0"
    And it holds no LineType component
    When validate() runs
    Then the call raises nothing

  Scenario: A line type that names neither a standard type nor a line type is reported
    Given a PyPSA network "n" with no timesteps
    And it holds Bus "x"
    And it holds Bus "y"
    And it holds Line "l" with bus0="x", bus1="y", type="no such type"
    And it holds no LineType component
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Line.l.type" whose message names "no such type"

  Scenario: A curve on an attribute that takes no curve is reported alone
    Given a PyPSA document with 0 timesteps
    And the document holds Bus "a"
    And the document holds Generator "coal" with bus="a", p_nom=100.0
    And the document's Generator "coal" holds a p_max_pu curve through ("0.5", 0.0) and ("0.8", 1.0)
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.coal.p_max_pu" whose message names "not curve-capable"
    And no problem message names "start at 0"

  Scenario: A value whose kind the framework contradicts is reported alone
    Given a PyPSA document with the timesteps "t0", "t1" and "t2"
    And the document holds Bus "a"
    And the document holds Generator "g" with bus="a"
    And the document's Generator "g" holds p_nom as a series of [1.0, 2.0]
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 1 problem
    And the error holds a problem located at "Generator.g.p_nom" whose message names "it is a constant"
    And no problem message names "2 values"
    And no problem message names "3 timesteps"

  Scenario: Problems are listed by component type, name and attribute, whatever order the components were added in
    Given a PyPSA document with the timesteps "t0", "t1" and "t2"
    And the document holds Bus "a"
    And the document holds Link "l" with bus0="a", bus1="ghost"
    And the document holds Generator "zeta" with bus="ghost", p_max_pu=[0.1, 0.4]
    And the document holds Generator "alpha" with bus="ghost"
    And the document is read through parse_model
    When validate() runs
    Then the call raises InvalidNetworkValuesError
    And the error holds 4 problems
    And the problems are located, in this order, at "Generator.alpha.bus", "Generator.zeta.bus", "Generator.zeta.p_max_pu" and "Link.l.bus1"
