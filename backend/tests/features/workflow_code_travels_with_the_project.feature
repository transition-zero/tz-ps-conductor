# Bound to tests/steps/workflow_code_copies.py and run by tests/test_features.py.
#
# An unversioned warehouse, because only a file-backed kind has a project directory to
# copy. A PostgreSQL warehouse keeps a version's code in the object store.

Feature: A copy of a project directory carries its workflows

  Scenario: A project directory copied into another storage root opens its workflows
    Given an unversioned warehouse holding a project whose workflow has two versions
    When the project directory is copied into a second storage root
    Then the workflow of the copy opens, and reads back the code of its current version
    And the workflow of the copy reads back the code of its first version
