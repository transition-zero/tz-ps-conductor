# Bound to tests/steps/series_items.py, with wordings from series_patch.py, series_reads.py,
# series_index.py and network_versions.py, and run by tests/test_features.py.
#
# The network is the dispatch network of series_patch.feature over "t0" and "t1": bus
# "zone_1", generator "gas", and load "demand" with a static p_set of 30. An item path is
# "<url token>/<attribute>/<component name>" below the network's series, sent as written,
# so a feature percent-encodes a segment itself.

Feature: Reading, replacing and deleting one series

  Scenario Outline: A put series reads back as written, in one new version, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "loads/p_set/demand" is put as [30.0, "Infinity"]
    Then the API answers 200
    And the change answers a version the network did not hold before
    And the ETag names the version the body reports
    When the series item "loads/p_set/demand" is read
    Then the API answers 200
    And the item holds [30.0, "Infinity"] over ["t0", "t1"]
    And the read names the network's current version in its body, not in its ETag

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Each write makes exactly one version, and one that changes nothing makes none
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the current version of network "baseline" of "acme" is remembered as "before"
    And the series item "loads/p_set/demand" is put as [30.0, 20.0]
    Then the API answers 200
    And the network holds exactly one version after "before", the one the body reports
    And the write is reported created
    And the change names as changed: loads.demand.p_set
    And the change names as unchanged: nothing
    When the current version of network "baseline" of "acme" is remembered as "put"
    And the series item "loads/p_set/demand" is put as [30.0, 20.0]
    Then the API answers 200
    And the network holds no version after "put", which the body reports
    And the write is reported not created
    And the change names as changed: nothing
    And the change names as unchanged: loads.demand.p_set
    When the current version of network "baseline" of "acme" is remembered as "again"
    And the series item "loads/p_set/demand" is deleted
    Then the API answers 200
    And the network holds exactly one version after "again", the one the body reports

  Scenario Outline: A <method> saves the title and description it is given
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is <method> with "title=Upload%20p_set&description=Forward%20fill%2C%202%20values%20filled"
    Then the API answers 200
    When the version the body reports is remembered as "written"
    And version "written" of network "baseline" of "acme" is read
    Then the version body is titled "Upload p_set"
    And the version body is described as "Forward fill, 2 values filled"

    Examples:
      | method            |
      | put as [5.0, 5.0] |
      | deleted           |

  Scenario Outline: A <method> left untitled keeps the server's title and request note: "<query>"
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is <method> with "<query>"
    Then the API answers 200
    When the version the body reports is remembered as "written"
    And version "written" of network "baseline" of "acme" is read
    Then the version body is titled "<title>"
    And the version body is described by its request note

    Examples:
      | method            | query                        | title                            |
      | put as [5.0, 5.0] |                              | update series loads demand p_set |
      | put as [5.0, 5.0] | description=                 | update series loads demand p_set |
      | put as [5.0, 5.0] | title=Upload&description=%20 | Upload                           |
      | deleted           |                              | delete series loads demand p_set |
      | deleted           | description=%20%20           | delete series loads demand p_set |

  # A version keeps the first line of its title, so one with a line break is refused, as
  # the batch refuses it. No backend stores the NUL character.
  Scenario Outline: A <method> with a title no version can keep is refused: "<query>"
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the network's current version is remembered
    And the series item "loads/p_set/demand" is <method> with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "query.title"
    And the network is still at the version that was remembered

    Examples:
      | method            | query                  |
      | put as [5.0, 5.0] | title=                 |
      | put as [5.0, 5.0] | title=%20%20           |
      | put as [5.0, 5.0] | title=line%20one%0Atwo |
      | put as [5.0, 5.0] | title=line%20one%0Dtwo |
      | deleted           | title=%20              |
      | deleted           | title=line%20one%0A    |
      | put as [5.0, 5.0] | title=line%20one%00two |
      | deleted           | title=line%20one%00two |

  Scenario: A put replaces the series another write left
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is put as ["NaN", -1.5]
    Then the API answers 200
    When the series item "loads/p_set/demand" is read
    Then the item holds ["NaN", -1.5] over ["t0", "t1"]

  Scenario Outline: A delete leaves the attribute unset, not back at the static, on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is deleted
    Then the API answers 200
    And the ETag names the version the body reports
    And the load body for "demand" carries no p_set
    When the series index of the read network is read
    Then the read holds exactly ""
    When the series item "loads/p_set/demand" is read
    Then the API answers 404
    And the problem is a "series-not-found"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A series the network does not hold is not found by a <method>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "loads/p_set/demand" is <method>
    Then the API answers 404
    And the problem is a "series-not-found"
    And the network is still at the version that was remembered

    Examples:
      | method  |
      | read    |
      | deleted |

  Scenario Outline: A component the network does not hold is not found by a <method>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "loads/p_set/ghost" is <method>
    Then the API answers 404
    And the problem is a "component-not-found"
    And the network is still at the version that was remembered

    Examples:
      | method                   |
      | read                     |
      | deleted                  |
      | put as [30.0, 20.0]      |

  # No backend stores the NUL character, so no series is named by one.
  Scenario Outline: A <method> naming a series with the NUL character is refused: "<path>"
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "<path>" is <method>
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal locates "<location>"
    And the network is still at the version that was remembered

    Examples:
      | method              | path                   | location            |
      | read                | loads/p_set%00x/demand | path.attribute      |
      | put as [30.0, 20.0] | loads/p_set%00x/demand | path.attribute      |
      | deleted             | loads/p_set%00x/demand | path.attribute      |
      | read                | loads/p_set/dem%00and  | path.component_name |
      | put as [30.0, 20.0] | loads/p_set/dem%00and  | path.component_name |
      | deleted             | loads/p_set/dem%00and  | path.component_name |

  Scenario Outline: A url token the framework does not declare is not found by a <method>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "widgets/p_set/demand" is <method>
    Then the API answers 404
    And the problem is a "component-type-not-found"

    Examples:
      | method              |
      | read                |
      | deleted             |
      | put as [30.0, 20.0] |

  Scenario Outline: A <method> naming a version the network has moved past is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the current version of network "baseline" of "acme" is remembered as "read"
    And the series item "loads/p_set/demand" is put as [10.0, 10.0]
    And the network's current version is remembered
    And the series item "loads/p_set/demand" is <method> if the network is still at version "read"
    Then the API answers 412
    And the problem is a "precondition-failed"
    And the network is still at the version that was remembered

    Examples:
      | method              |
      | deleted             |
      | put as [5.0, 5.0]   |

  Scenario Outline: A <method> naming the current version lands
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the current version of network "baseline" of "acme" is remembered as "read"
    And the series item "loads/p_set/demand" is <method> if the network is still at version "read"
    Then the API answers 200

    Examples:
      | method              |
      | deleted             |
      | put as [5.0, 5.0]   |

  Scenario Outline: A put the network cannot take is refused, located on that series: <reason>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "<path>" is put as <values>
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "<located>"
    And the refusal says "<reason>"
    And the network is still at the version that was remembered

    Examples:
      | path                 | values         | located             | reason                                  |
      | loads/p_set/demand   | [30.0]         | Load.demand.p_set   | 1 value(s) and this network has 2       |
      | loads/p_set/demand   | []             | Load.demand.p_set   | holds no value                          |
      | generators/p_nom/gas | [30.0, 20.0]   | Generator.gas.p_nom | takes no series for 'p_nom'             |
      | loads/p_set/demand   | [30.0, true]   | Load.demand.p_set   | not a number at timestep index 1        |
      | loads/p_set/demand   | [30.0, "1.5"]  | Load.demand.p_set   | not a number at timestep index 1        |
      | loads/p_set/demand   | [30.0, null]   | Load.demand.p_set   | holds null at timestep index 1          |

  Scenario: A series on a numbered bus port is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps with buses "a", "b" and "c" and a link "l" with bus2 "c"
    And the network's current version is remembered
    When the series item "links/bus2/l" is put as [1.0, 2.0]
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Link.l.bus2"
    And the refusal says "takes no series for 'bus2'"
    And the network is still at the version that was remembered

  Scenario: A numbered output port cannot be written outside a solve
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps with buses "a", "b" and "c" and a link "l" with bus2 "c"
    And the network's current version is remembered
    When the series item "links/p2/l" is put as [1.0, 2.0]
    Then the API answers 422
    And the problem is a "invalid-uploaded-series"
    And the refusal names the series "Link.l.p2"
    And the refusal says "takes no series for 'p2'"
    And the network is still at the version that was remembered

  Scenario Outline: A body that is not one series' values is refused: <body>
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    And the network's current version is remembered
    When the series item "loads/p_set/demand" is sent the body <body>
    Then the API answers 422
    And the problem is a "malformed-series-change"
    And the network is still at the version that was remembered

    Examples:
      | body                                  |
      | [30.0, 20.0]                          |
      | {}                                    |
      | {"values": null}                      |
      | {"values": 30.0}                      |
      | {"values": [30.0, 20.0], "extra": 1}  |
      | {"values":                            |

  Scenario: A put in another media type is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0] in "text/csv"
    Then the API answers 415
    And the problem is a "unsupported-media-type"

  Scenario: An item read that names a version is cacheable for good
    Given a running API against an empty unversioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the version the write answered is remembered
    And the series item "loads/p_set/demand" is read at the remembered version
    Then the API answers 200
    And the response is cacheable for good
    When the series item "loads/p_set/demand" is read
    Then the API answers 200
    And the response must be revalidated before it is reused

  Scenario: A read at an earlier version answers that version's series
    Given a running API against an empty versioned warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the version the write answered is remembered
    And the series item "loads/p_set/demand" is put as [1.0, 2.0]
    And the series item "loads/p_set/demand" is read at the remembered version
    Then the API answers 200
    And the item holds [30.0, 20.0] over ["t0", "t1"]
    And the read names the remembered version in its body, not in its ETag

  Scenario: A read takes a window of the time axis by index
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is read with "offset=1&limit=1"
    Then the API answers 200
    And the item holds [20.0] over ["t1"]

  Scenario: A window past the last timestep answers the series with no value
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is read with "offset=5"
    Then the API answers 200
    And the item holds [] over []

  Scenario: The index and an item are both reachable beside each other
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series index of the read network is read
    Then the API answers 200
    And the read holds exactly "loads.p_set.demand"
    When the series item "loads/p_set/demand" is read
    Then the API answers 200
    And the item holds [30.0, 20.0] over ["t0", "t1"]

  Scenario: A bracketed attribute and a component name holding "@" and "/" are reachable
    Given a running API against an empty warehouse
    And a stub framework "stub-fw" declaring a "Tech" at "techs" with a series field "flow_cap_max[carriers=power]"
    And project "acme" holds network "baseline" on "stub-fw" over 2 timesteps with tech "ccgt@region1/a"
    When the series item "techs/flow_cap_max%5Bcarriers%3Dpower%5D/ccgt%40region1%2Fa" is put as [0.5, 1.0]
    Then the API answers 200
    When the series index of the read network is read
    Then the read holds exactly "techs.flow_cap_max[carriers=power].ccgt@region1/a"
    When the series item "techs/flow_cap_max%5Bcarriers%3Dpower%5D/ccgt%40region1%2Fa" is read
    Then the API answers 200
    And the item holds [0.5, 1.0] over ["t0", "t1"]
    When the series item "techs/flow_cap_max%5Bcarriers%3Dpower%5D/ccgt%40region1%2Fa" is deleted
    Then the API answers 200
    When the series index of the read network is read
    Then the read holds exactly ""

  Scenario: Every item request leaves no object behind
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, 20.0]
    And the series item "loads/p_set/demand" is read
    And the series item "loads/p_set/demand" is put as [30.0]
    And the series item "loads/p_set/demand" is deleted
    Then the API answers 200
    And the object store holds no staged object

  Scenario: An item read whose query fails answers a problem, not a truncated body
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" over 2 timesteps
    When the series item "loads/p_set/demand" is put as [30.0, "Infinity"]
    And every series query fails
    And the series item "loads/p_set/demand" is read
    Then the API answers 500
    And the problem is a "internal-error"
    And the object store holds no staged object
