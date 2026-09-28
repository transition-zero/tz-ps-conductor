# Acceptance scenarios for E5 — migration from the git-JSON warehouse and
# coexistence during transition (PRD FR-8). Spec-stage: moves to
# backend/tests/features/ when E5 starts.
#
# Vocabulary: the importer reads an existing git warehouse (refs under
# refs/tz-ps-warehouse, one JSON blob per version) and replays it into a Dolt
# warehouse version by version. It is read-only over the source. The
# verification pass loads every (network, version) from both warehouses and
# compares the models for equality before the git adapter is demoted.

Feature: Migration from the git-JSON warehouse

  Scenario: A linear history migrates with lineage intact
    Given a git warehouse with project "alpha" holding network "grid" with 7 versions
    When the importer migrates the warehouse to Dolt
    Then the Dolt warehouse lists network ("alpha", "grid") with 7 versions
    And every version keeps its number, title, description and created_at
    And every version's parent matches the git warehouse's lineage

  Scenario: A branched history migrates with both lines
    Given a git warehouse where version 5 has two children saved with explicit parents
    When the importer migrates the warehouse to Dolt
    Then both descendant lines exist in the Dolt history
    And each keeps its recorded parent_version_id

  Scenario: Every migrated version loads to an equal model
    Given a migrated warehouse
    When the verification pass loads every network at every version from both warehouses
    Then each Dolt-loaded NetworkModel compares equal to its git-loaded counterpart

  Scenario: The importer never writes to the source
    Given a git warehouse about to be migrated
    When the importer runs to completion
    Then the git warehouse's refs and objects are unchanged
    And re-running the importer is a no-op reporting nothing new to migrate

  Scenario: Both warehouses stay readable during the transition
    Given a machine with a migrated Dolt warehouse and the original git warehouse
    When the warehouse kind is switched between GIT and DOLT across restarts
    Then each kind serves its own data without interfering with the other

  Scenario: Names that slug identically migrate without collision
    # The warehouse contract stores names verbatim; only paths/refs use lossy
    # slugs. Two networks whose names differ only in characters lost by the
    # slug must remain distinct after migration.
    Given a git warehouse with networks "My Grid" and "my-grid" in project "alpha"
    When the importer migrates the warehouse to Dolt
    Then both networks exist and are listed with their exact original names
