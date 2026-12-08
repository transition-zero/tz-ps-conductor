# Bound to tests/steps/series_read_revalidation.py, series_reads.py,
# framework_description.py, response_compression.py and api_lifecycle.py, and run by
# tests/test_features.py.
#
# A series read's ETag digests the version it was read at, the time the network was first
# written, the version's status, which of the six series reads answers it, the network's
# framework and every parameter that narrows the body.

Feature: Revalidating a series read with the ETag it was served

  Scenario Outline: A <read> revalidated with the <form> ETag it was served answers 304 on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the <read> of the read network is read
    And the ETag the series read was served is remembered
    And the <read> of the read network is read with the <form> remembered ETag
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served
    And the response must be revalidated before it is reused
    And the response varies by Accept-Encoding

    Examples:
      | read         | form   | backend     |
      | series       | strong | versioned   |
      | series       | weak   | versioned   |
      | series       | strong | unversioned |
      | series index | strong | versioned   |
      | series index | strong | unversioned |
      | series item  | strong | versioned   |
      | series item  | strong | unversioned |

  Scenario Outline: A <read> revalidated after a write answers the new version on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the <read> of the read network is read
    And the ETag the series read was served is remembered
    And the p_set of load "demand" is changed
    And the <read> of the read network is read with the strong remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag

    Examples:
      | read         | backend     |
      | series       | versioned   |
      | series       | unversioned |
      | series index | versioned   |
      | series index | unversioned |
      | series item  | versioned   |
      | series item  | unversioned |

  Scenario Outline: A <read> revalidated after its network was deleted and created again answers the new network on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the <read> of the read network is read
    And the ETag the series read was served is remembered
    And network "baseline" of "acme" is deleted
    And the read network is created again over 3 timesteps
    And every series of the read network is written
    And the <read> of the read network is read with the strong remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag

    Examples:
      | read         | backend     |
      | series       | versioned   |
      | series       | unversioned |
      | series index | versioned   |
      | series index | unversioned |
      | series item  | versioned   |
      | series item  | unversioned |

  Scenario: A narrowed read does not match the ETag of the whole read
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network is read
    And the ETag the series read was served is remembered
    And the series of the read network are read with "type=loads" and the remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag
    And the read holds exactly "loads.p_set.demand, loads.p_set.spare"

  Scenario: A series index read does not match the ETag of the whole series read
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network is read
    And the ETag the series read was served is remembered
    And the series index of the read network is read with the strong remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag

  Scenario: A read narrowed by two component names does not match the ETag of one name holding both
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network are read with "component=demand%0Aspare"
    And the ETag the series read was served is remembered
    And the series of the read network are read with "component=demand&component=spare" and the remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag

  Scenario Outline: A <read> that offers a star is answered 304
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the <read> of the read network is read
    And the ETag the series read was served is remembered
    And the <read> of the read network is read, offering a star
    Then the API answers 304
    And the response carries no body
    And the ETag is the one the first read was served

    Examples:
      | read         |
      | series       |
      | series index |
      | series item  |

  Scenario Outline: A <read> that offers a star beside a tag is answered 200
    A star is a whole If-None-Match or nothing, so a field that holds one beside a tag
    names no representation the server holds.

    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the <read> of the read network is read
    And the ETag the series read was served is remembered
    And the <read> of the read network is read, offering the remembered ETag and a star
    Then the API answers 200

    Examples:
      | read         |
      | series       |
      | series index |
      | series item  |

  Scenario: A window does not match the ETag of another window
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network is read
    And the ETag the series read was served is remembered
    And the series of the read network are read with "offset=1&limit=1" and the remembered ETag
    Then the API answers 200
    And the series read's ETag differs from the remembered ETag
    And the read's timesteps are "t1"
