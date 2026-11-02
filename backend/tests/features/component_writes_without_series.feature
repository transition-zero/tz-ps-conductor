# Bound to steps in component_writes_without_series.py, component_reads_without_series.py and
# api_lifecycle.py, and run by tests/test_features.py.
#
# An edit route reads the network without its series' values and saves only what it
# changed, so no write loads the whole network. 600 timesteps is past the 512 values a
# stored version keeps in its document, so the series here are held apart from it.

Feature: Writing components without the network's series values

  Scenario Outline: The write "<write>" loads no whole network on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with a long series on its generators and load
    When a full load of a network is refused from here on
    And the write "<write>" is sent to "acme"/"baseline"
    Then the API answers <status>

    Examples:
      | backend     | write                          | status |
      | versioned   | a change to generator gas      | 200    |
      | versioned   | a new generator                | 201    |
      | versioned   | a delete of generator wind     | 200    |
      | versioned   | a rename of generator gas      | 200    |
      | versioned   | a batch of edits               | 200    |
      | versioned   | a change of the description    | 200    |
      | versioned   | a run                          | 202    |
      | unversioned | a change to generator gas      | 200    |
      | unversioned | a new generator                | 201    |
      | unversioned | a delete of generator wind     | 200    |
      | unversioned | a rename of generator gas      | 200    |
      | unversioned | a batch of edits               | 200    |
      | unversioned | a change of the description    | 200    |
      | unversioned | a run                          | 202    |

  Scenario Outline: The write "<write>" leaves the input series "<series>" on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with a long series on its generators and load
    When the write "<write>" is sent to "acme"/"baseline"
    Then the input series of "acme"/"baseline" are "<series>"

    Examples:
      | backend     | write                      | series                                                        |
      | versioned   | a change to generator gas  | generators/gas/p_max_pu, generators/wind/p_max_pu, loads/demand/p_set  |
      | versioned   | a delete of generator wind | generators/gas/p_max_pu, loads/demand/p_set                    |
      | versioned   | a rename of generator gas  | generators/gas2/p_max_pu, generators/wind/p_max_pu, loads/demand/p_set |
      | versioned   | a batch of edits           | generators/wind/p_max_pu, loads/demand/p_set                   |
      | unversioned | a change to generator gas  | generators/gas/p_max_pu, generators/wind/p_max_pu, loads/demand/p_set  |
      | unversioned | a delete of generator wind | generators/gas/p_max_pu, loads/demand/p_set                    |
      | unversioned | a rename of generator gas  | generators/gas2/p_max_pu, generators/wind/p_max_pu, loads/demand/p_set |
      | unversioned | a batch of edits           | generators/wind/p_max_pu, loads/demand/p_set                   |
