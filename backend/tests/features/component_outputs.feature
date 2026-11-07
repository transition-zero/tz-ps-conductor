# Bound to tests/steps/component_outputs.py, with wordings from api_lifecycle.py,
# component_listings.py, component_list_revalidation.py, series_patch.py and
# output_series_reads.py, and run by tests/test_features.py.
#
# The expansion network is one bus with a 30 MW load and a gas generator whose capacity
# costs 10 per MW, so its results hold a p_nom_opt constant and a p series of one value.
# The dispatch network over 2 timesteps, with a p_set uploaded for its load, holds a p
# series of two values.

Feature: Reading the outputs of a component type with its rows

  Scenario Outline: A solved version answers each component's output constants, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the "generators?outputs=true" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing holds 1 components
    And the listing's outputs have the status "succeeded"
    And the listing's outputs give generator "gas" a p_nom_opt of 30.0
    And the listing's outputs give generator "gas" a p of 30.0
    And the listing's outputs hold no series length
    And no generator in the listing holds a p_nom_opt

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A solved version answers the length of each longer output series, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When a p_set of 30.0 then 20.0 is uploaded for load "demand"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the "generators?outputs=true" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing's outputs give generator "gas" an output series p of 2 values
    And the listing's outputs give generator "gas" no p value

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A version with no solve answers its status and no values, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the "generators?outputs=true" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing holds 1 components
    And the listing's outputs have the status "not_run"
    And the listing's outputs hold no value and no series length

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: An edit after a solve leaves the current version with no outputs
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the buses zone_2 are posted to "acme"/"baseline"
    And the "generators?outputs=true" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing's outputs have the status "not_run"
    And the listing's outputs hold no value and no series length

  Scenario: A read without outputs holds no outputs member, and both reads carry a marked ETag that differs from the other
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the "generators" of "acme"/"baseline" are listed
    Then the API answers 200
    And the component listing holds no outputs member
    And the listing's ETag is not the bare version id
    When the ETag the listing was served is remembered
    And the "generators?outputs=true" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing's ETag is not the bare version id
    And the listing's ETag differs from the remembered ETag

  Scenario: A read with outputs is not modified by the ETag of the read without them
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    And the "generators" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And the "generators?outputs=true" of "acme"/"baseline" are listed with the strong remembered ETag
    Then the API answers 200
