# Bound to tests/steps/attachments.py and run by tests/test_features.py.
#
# An attachment is a named byte blob a network version holds beside its document. The
# stub framework is the one tests/conftest.py registers, so no framework package is
# involved. "Composer is stopped and started again" drops every dependency the
# composition root built, so the next read comes from storage.

Feature: Attachments in the warehouse

  Scenario Outline: An attachment is saved and read back with its version
    Given a <kind> warehouse and a network on a stub framework with an attachment "stub/blob.bin" holding the 256 bytes 0x00 to 0xff
    When the network is saved and Composer is stopped and started again
    Then the saved version reads back the attachment "stub/blob.bin" with the same 256 bytes

    Examples:
      | kind |
      | git  |
      | JSON |

  Scenario Outline: A version's document holds no copy of its attachments' bytes
    Given a <kind> warehouse and a network on a stub framework with an attachment "stub/blob.bin"
    When the network is saved
    Then the attachment is stored <where>
    And the stored version document holds neither the attachment's bytes nor a base64 encoding of them

    Examples:
      | kind | where                                                                   |
      | git  | at attachments/stub/blob.bin in the version's tree, beside its document |
      | JSON | as a file beside the network's JSON file                                |

  Scenario Outline: A version derived from another keeps its attachments
    Given a saved network on a stub framework with an attachment "stub/blob.bin"
    When the modeller <change>
    Then the version that results holds the attachment "stub/blob.bin" with the same bytes

    Examples:
      | change                                               |
      | sets a component attribute and saves                 |
      | patches a series and saves                           |
      | slices the time axis and saves                       |
      | changes a constraint and saves                       |
      | renames the network's project                        |
      | copies the network into another project              |
      | restores an earlier version that held the attachment |

  Scenario: An attachment survives a save where the network's framework is not installed
    Given a network saved on framework "stub" with an attachment "stub/blob.bin"
    And a Composer in which "stub" is registered as unsupported
    When the modeller sets one of the network's attributes and saves
    Then the new version holds the attachment "stub/blob.bin" with the same bytes

  Scenario Outline: A version published from a solve keeps the submitted version's attachments
    Given a saved network on a stub framework with an attachment "stub/blob.bin"
    And a stub solver whose run ends <outcome>
    When the modeller submits a run and polls it to completion
    Then the version published from the run holds the attachment "stub/blob.bin" with the same bytes
    And every input attribute of the published version equals the submitted version's

    Examples:
      | outcome                            |
      | succeeded                          |
      | with failure reason "infeasible"   |
      | with failure reason "solver_error" |

  Scenario: A version stored before attachments existed loads with none
    Given a git warehouse written by the Composer release before this change, holding a PyPSA network
    When the modeller sets a generator's marginal cost and saves
    Then the network had no attachment when it loaded
    And the new version holds the edited cost and no attachment

  Scenario: An attachment set over the cap is refused when it is saved
    Given a carried data cap of 1000 bytes and a saved network on a stub framework with no attachment
    When the modeller adds an attachment "stub/blob.bin" of 1001 bytes and saves
    Then the save is refused and names the total size of 1001 bytes and the cap of 1000 bytes
    And no new version of the network is written

  Scenario Outline: An attachment name follows the naming rules
    Given a network on a stub framework
    When the modeller adds an attachment named "<name>" and saves
    Then <outcome>

    Examples:
      | name                | outcome                                                         |
      | sienna/carried.json | the save succeeds and the attachment reads back under that name |
      | Sienna/carried.json | the attachment is refused, naming "Sienna/carried.json"         |
      | sienna/../x.bin     | the attachment is refused, naming "sienna/../x.bin"             |
      | /carried.json       | the attachment is refused, naming "/carried.json"               |
      | sienna//x.bin       | the attachment is refused, naming "sienna//x.bin"               |
      | sienna/.git/x.bin   | the attachment is refused, naming "sienna/.git/x.bin"           |

  Scenario: An attachment name that is the directory of another attachment is refused
    Given a network on a stub framework
    When the modeller adds attachments named "sienna" and "sienna/x.bin" and saves
    Then the attachment is refused, naming "sienna/x.bin"

  Scenario: A save that keeps its attachments unchanged is not refused after the cap is lowered
    Given a network on a stub framework with an attachment of 1001 bytes, saved under a carried data cap of 2000 bytes
    And Composer started again with a carried data cap of 1000 bytes
    When the modeller sets one of the network's attributes and saves
    Then the save succeeds
    And the new version holds the attachment with the same bytes
