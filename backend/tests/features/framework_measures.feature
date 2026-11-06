# Bound to tests/steps/framework_measures.py, with wordings from constraint_vocabulary.py,
# framework_description.py and api_lifecycle.py, and run by tests/test_features.py.

Feature: Publishing the measures and built-ins a derived value may call

  Scenario: PyPSA publishes each measure and built-in with its unit and dimensions
    Given a running API against an empty warehouse
    When the measures of framework "pypsa" are read
    Then the API answers 200
    And the framework's measures are
      | name               | unit     | dimensions       |
      | optimal_capacity   | MW       | components       |
      | installed_capacity | MW       | components       |
      | supply             | MWh      | components, time |
      | withdrawal         | MWh      | components, time |
      | capex              | currency | components       |
      | opex               | currency | components, time |
      | revenue            | currency | components, time |
    And the framework's built-ins are
      | name            | unit         | dimensions       |
      | capacity_factor | p.u.         | components       |
      | curtailment     | MWh          | components, time |
      | market_value    | currency/MWh | components       |
      | hours           | h            |                  |
      | objective       | currency     |                  |

  Scenario: Calliope publishes only the measures and built-ins it provides
    Given a running API against an empty warehouse
    When the measures of framework "calliope" are read
    Then the API answers 200
    And the framework's measures are
      | name             | unit   | dimensions       |
      | optimal_capacity | power  | components       |
      | supply           | energy | components, time |
      | withdrawal       | energy | components, time |
      | capex            | cost   | components       |
      | opex             | cost   | components, time |
    And the framework's built-ins are
      | name            | unit     | dimensions |
      | capacity_factor | unitless | components |
      | hours           | h        |            |
      | objective       | cost     |            |

  Scenario: A framework that provides no measures publishes none
    Given a running API against an empty warehouse
    And a stub framework "plain-fw" that takes no constraints is installed
    When the measures of framework "plain-fw" are read
    Then the API answers 200
    And the framework publishes no measures and no built-ins

  Scenario: The measures are revalidated before reuse, and answer 304 while current
    Given a running API against an empty warehouse
    When the measures of framework "pypsa" are read
    Then the response must be revalidated before it is reused
    When the measures of framework "pypsa" are read again with the ETag they were served
    Then the API answers 304
    And the response carries no body

  Scenario: The measures of a framework this deployment lacks are not found
    Given a running API against an empty warehouse
    When the measures of framework "genx" are read
    Then the API answers 404
    And the problem is a "framework-not-found"
