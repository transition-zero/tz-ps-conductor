Feature: Checking what a component names
  A component names other components, as a generator names its bus and its carrier. A
  name the framework requires, such as a generator's bus, must be of a component the
  network holds, or the write is refused and nothing is saved. Any other name, such as a
  generator's carrier, may be of nothing: the write is saved, and warns of it. A write
  warns only of the names it leaves naming nothing, never of those the network held before
  it.

  Scenario: A generator on a bus the network does not hold is not added
    Given a project with an empty network
    When the modeller adds generator "g" on bus "nowhere"
    Then the addition is refused because generator "g" names bus "nowhere", which the network does not hold
    And the addition makes no new version of the network
    And the network holds no generator "g"

  Scenario: A link whose third bus the network does not hold is not added
    Given a project with an empty network
    And the network holds bus "x"
    And the network holds bus "y"
    When the modeller adds link "l" from bus "x" to bus "y" and bus "ghost"
    Then the addition is refused because link "l" names bus "ghost" through bus2, which the network does not hold

  Scenario: A generator whose carrier the network does not hold is added, with a warning
    Given a project with an empty network
    And the network holds bus "b"
    When the modeller adds generator "g" on bus "b" with carrier "nope"
    Then the addition warns that the carrier of generator "g" names nothing
    And the network holds generator "g"

  Scenario: A generator whose bus and carrier the network holds is added with no warning
    Given a project with an empty network
    And the network holds carrier "wind"
    And the network holds bus "b"
    When the modeller adds generator "g" on bus "b" with carrier "wind"
    Then the addition warns of nothing

  Scenario: An empty carrier is not checked
    Given a project with an empty network
    And the network holds bus "b"
    When the modeller adds generator "g" on bus "b" with carrier ""
    Then the addition warns of nothing

  Scenario: A shape drawn for a line the network does not hold is added, with a warning
    Given a project with an empty network
    When the modeller adds shape "s" drawn for line "missing"
    Then the addition warns that the idx of shape "s" names nothing

  Scenario: A shape is checked against the type it is drawn for
    Given a project with an empty network
    And the network holds bus "b"
    When the modeller adds shape "s" drawn for bus "b"
    Then the addition warns of nothing

  Scenario: A global constraint on a bus the network does not hold is added, with a warning
    Given a project with an empty network
    When the modeller adds global constraint "co2" on bus "nowhere"
    Then the addition warns that the bus of global constraint "co2" names nothing

  Scenario: A line of a standard type the framework ships is added with no warning
    Given a project with an empty network
    And the network holds bus "x"
    And the network holds bus "y"
    When the modeller adds line "l" from bus "x" to bus "y" of type "Al/St 240/40 2-bundle 220.0"
    Then the addition warns of nothing

  Scenario: A line of a line type the network holds is added with no warning
    Given a project with an empty network
    And the network holds bus "x"
    And the network holds bus "y"
    And the network holds line type "own"
    When the modeller adds line "l" from bus "x" to bus "y" of type "own"
    Then the addition warns of nothing

  Scenario: A line of a type that is neither standard nor held is not added
    Given a project with an empty network
    And the network holds bus "x"
    And the network holds bus "y"
    When the modeller adds line "l" from bus "x" to bus "y" of type "no such type"
    Then the addition is refused because line "l" names type "no such type", which the network does not hold
    And the addition makes no new version of the network

  Scenario: A transformer of a type that is neither standard nor held is not added
    Given a project with an empty network
    And the network holds bus "x"
    And the network holds bus "y"
    When the modeller adds transformer "t" from bus "x" to bus "y" of type "no such type"
    Then the addition is refused because transformer "t" names type "no such type", which the network does not hold

  Scenario: A change to a carrier the network does not hold is saved, with a warning
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    When the modeller changes the carrier of generator "gas" to "nope"
    Then the change warns that the carrier of generator "gas" names nothing

  @http_only
  Scenario: An addition does not warn of a carrier that named nothing before it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "orphan" on bus "zone_1" with carrier "nope"
    When the modeller adds carrier "wind"
    Then the addition warns of nothing

  @http_only
  Scenario: A change does not warn of a carrier that named nothing before it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds generator "orphan" on bus "zone_1" with carrier "nope"
    When the modeller changes generator "gas" to a p_nom of 120
    Then the change warns of nothing

  @http_only
  Scenario: A change warns only of the carrier it leaves naming nothing
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "gas" on bus "zone_1"
    And the network holds generator "orphan" on bus "zone_1" with carrier "nope"
    When the modeller changes the carrier of generator "gas" to "missing"
    Then the change warns that the carrier of generator "gas" names nothing

  @http_only
  Scenario: A removal does not warn of a carrier that named nothing before it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds load "demand" on bus "zone_1"
    And the network holds generator "orphan" on bus "zone_1" with carrier "nope"
    When the modeller removes load "demand"
    Then the removal warns of nothing

  @http_only
  Scenario: A change that adds and removes the carrier a generator names does not warn of it
    Given a project with an empty network
    And the network holds bus "zone_1"
    And the network holds generator "orphan" on bus "zone_1" with carrier "nope"
    When the modeller plans to add carrier "nope"
    And the modeller plans to remove carrier "nope"
    And the modeller plans to add carrier "wind"
    And the modeller saves the planned edits as one change
    Then the edits warn of nothing
