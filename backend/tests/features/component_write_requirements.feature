Feature: What a write must supply, and what a default means

  # PyPSA marks `model`, `x` and `r` required and then fills each from the
  # registry's default when a component is added, so a write that omits them is
  # complete. Required here means required with no default.
  Scenario: A field the framework fills itself may be omitted from a write
    Given a PyPSA network with no components
    When a transformer is created naming only its two buses
    Then the transformer is created
    And its write body carries only its name, its type and its two buses

  Scenario: A field the framework fills nothing for is demanded
    Given a PyPSA network with no components
    When a transformer is created naming only one of its two buses
    Then the creation is refused, naming the bus that is missing

  # The default says what the framework will do with a field nobody set. Storing
  # it as a value would make a network claim a nominal power its author never
  # wrote, and the claim would survive every later read.
  Scenario: A registry default is not stored as a value
    Given a PyPSA network with no components
    When a generator is created without a nominal power
    Then the generator reports no nominal power
    And its write body carries none
