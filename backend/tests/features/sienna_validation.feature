# Bound to tests/steps/sienna_validation.py and run by tests/test_features.py.

Feature: Sienna validation

  validate() reports Sienna's own rules: a value and its units attribute are stored as the
  document gives them and never converted, a base power is positive where a value is per
  unit of it, a rating is positive, no two components share a Sienna id, and nothing,
  carried or modelled, references a component the network does not hold.

  # power_units governs every power value of a component, its active power limits included.
  Scenario: A zero base power with a per-unit attribute is reported
    Given a Sienna network with a generator whose active power limits are in component base
    When the modeller sets the generator's base power to 0 and validates
    Then validate() reports the generator as needing a positive base power for its per-unit limits

  Scenario Outline: A rating that is not positive is reported
    Given a Sienna network with a line rated 100 MW
    When the modeller sets the line's rating to <rating> and validates
    Then validate() reports the line's rating as not positive

    Examples:
      | rating |
      | 0      |
      | -10    |
