# Bound to tests/steps/component_list_revalidation.py, component_listings.py,
# framework_description.py, response_compression.py, write_preconditions.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# A component list's ETag digests the version it was read at, the component type it
# lists, the name prefix and page bounds that narrow it, the network's framework, and
# whether outputs were asked for.

Feature: Revalidating a component list with the ETag it was served

  Scenario Outline: A list of one type revalidated with the <form> ETag it was served answers 304 on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When the buses north_1, south_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And the "buses" of "acme"/"baseline" are listed with the <form> remembered ETag
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused
    And the response varies by Accept-Encoding

    Examples:
      | form   | backend     |
      | strong | versioned   |
      | weak   | versioned   |
      | strong | unversioned |
      | weak   | unversioned |

  Scenario Outline: A list of one type revalidated after a component was added answers the new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When the buses north_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And the buses south_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed with the strong remembered ETag
    Then the API answers 200
    And the response is served as application/json
    And the version the body reports is the current version of network "baseline" of "acme"
    And the listing's ETag is not the bare version id
    And the listing's ETag differs from the remembered ETag
    And the response must be revalidated before it is reused
    And the component listing reads north_1, south_1

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A list narrowed by <query> does not match the ETag of the whole list
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the buses north_1, south_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And the "buses" of "acme"/"baseline" are listed with "<query>" and the strong remembered ETag
    Then the API answers 200
    And the listing's ETag differs from the remembered ETag

    Examples:
      | query    |
      | limit=1  |
      | offset=1 |
      | name_prefix=s |

  Scenario: A list of a type the framework does not declare answers 404, even with an ETag that matches
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When the "buses" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And the "ghosts" of "acme"/"baseline" are listed with the strong remembered ETag
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "component-type-not-found"

  Scenario Outline: A list revalidated after its network was deleted and created again answers the new network's components on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline"
    When the buses north_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed
    And the ETag the listing was served is remembered
    And network "baseline" of "acme" is deleted
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the buses south_1 are posted to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed with the strong remembered ETag
    Then the API answers 200
    And the response is served as application/json
    And the component listing reads south_1

    Examples:
      | backend     |
      | versioned   |
      | unversioned |
