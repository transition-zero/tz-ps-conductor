# Bound to steps in component_reads_without_series.py, network_version_comparisons.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# No component body holds a series, so the reads of components answer from the stored
# document and never restore a series' numbers. 600 timesteps is past the 512 values a
# stored version keeps in its document, so the series here are held apart from it.

Feature: Reading components without their series' numbers

  Scenario Outline: The component read "<read>" reads no series' numbers on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with a long series on its generators and load
    When reading a series' values is refused from here on
    And the component read "<read>" of "acme"/"baseline" is sent
    Then the API answers 200

    Examples:
      | backend     | read                                                                                                                   |
      | versioned   | components/generators                                                                                                  |
      | versioned   | components/generators/gas                                                                                              |
      | versioned   | components:referrers?type=buses&name=zone_1                                                                            |
      | versioned   | POST components:referrers {"components": [{"type": "buses", "name": "zone_1"}, {"type": "generators", "name": "gas"}]} |
      | versioned   | components                                                                                                             |
      | unversioned | components/generators                                                                                                  |
      | unversioned | components/generators/gas                                                                                              |
      | unversioned | components:referrers?type=buses&name=zone_1                                                                            |
      | unversioned | POST components:referrers {"components": [{"type": "buses", "name": "zone_1"}, {"type": "generators", "name": "gas"}]} |
      | unversioned | components                                                                                                             |

  Scenario Outline: The component read "<read>" answers the bytes a full load answers
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with a long series on its generators and load
    When the component read "<read>" of "acme"/"baseline" is sent
    And the component reads are answered from a full load from here on
    And the component read "<read>" of "acme"/"baseline" is sent again
    Then both answers hold the same bytes

    Examples:
      | read                                                                                                                   |
      | components/generators?limit=1&offset=1                                                                                 |
      | components/generators?name_prefix=W                                                                                    |
      | components/generators                                                                                                  |
      | components/links/ccgt                                                                                                  |
      | components:referrers?type=buses&name=zone_1                                                                            |
      | POST components:referrers {"components": [{"type": "buses", "name": "zone_1"}, {"type": "generators", "name": "gas"}]} |
      | components                                                                                                             |
