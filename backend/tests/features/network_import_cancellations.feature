# Bound to tests/steps/network_import_cancellations.py and run by tests/test_features.py.
#
# "whose imports stop in each phase until let go" holds an import before it reads its file,
# and again once it has saved its network, so a scenario can read or cancel it there.

Feature: Following an import's phase, and cancelling an import

  Scenario: A running import reads its file, then saves its network, then has no phase
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import has begun reading its file
    Then the import reads "running" in phase "reading"
    When the import is let read its file
    And the import has saved its network
    Then the import reads "running" in phase "saving"
    When the import is let finish
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "example_3.nc"
    And the import has no phase

  Scenario: A queued import is cancelled before it starts, and never starts
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is cancelled
    Then the API answers 202
    And the answer reads as a cancelled import with no phase
    When the waiting imports are run
    And the import's workflow has ended
    Then the import reads as cancelled, and never started
    And project "acme" holds no network "iberia"
    And no file is staged

  Scenario: An import waiting behind another is cancelled, and its workflow with it
    Given a running API that imports one file at a time, whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import has begun reading its file
    And "example_3.nc" is uploaded to project "acme" as network "lusitania" in format "pypsa-netcdf"
    And the second import is cancelled
    Then the API answers 202
    And the second import reads as cancelled, and never started
    And the second import's workflow is cancelled
    And no file is staged for the second import

  Scenario: An import cancelled while it reads its file saves nothing, and frees the name
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import has begun reading its file
    And the import is cancelled
    Then the API answers 202
    And the answer reads as a cancelled import with no phase
    When the import is let read its file
    And the import's workflow has ended
    Then the import reads as cancelled
    And project "acme" holds no network "iberia"
    And no file is staged
    And a new import of "example_3.nc" as network "iberia" of "acme" succeeds

  Scenario: An import cancelled once it saved its network deletes it, and frees the name
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And the import is cancelled
    Then the API answers 202
    And the answer reads as a cancelled import with no phase
    When the import is let finish
    And the import's workflow has ended
    Then the import reads as cancelled
    And project "acme" holds no network "iberia"
    And no file is staged
    And a new import of "example_3.nc" as network "iberia" of "acme" succeeds

  Scenario: An import is not cancelled once its network holds a version it did not write
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And network "iberia" of "acme" is described as "Edited by hand"
    Then the API answers 200
    When the import is cancelled
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "import-finished"
    And network "iberia" of "acme" holds 2 versions
    When the import is let finish
    And the import is read
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "acme" from file "example_3.nc"
    And network "iberia" of "acme" holds 2 versions

  Scenario: A cancelled import keeps its network when a version it did not write lands first
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And the import is cancelled
    Then the API answers 202
    When network "iberia" of "acme" is described as "Edited by hand"
    Then the API answers 200
    When the import is let finish
    And the import's workflow has ended
    Then the import reads as cancelled
    And network "iberia" of "acme" holds 2 versions
    And no file is staged

  Scenario: A cancelled import keeps its network when a version it did not write lands after its check
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And a version lands on the network between the cancel's check and its delete
    And the import is cancelled
    Then the API answers 202
    When the import is let finish
    And the import's workflow has ended
    Then the import reads as cancelled
    And network "iberia" of "acme" holds 2 versions
    And no file is staged

  Scenario: An import cancelled once it saved its network deletes it, though the first delete times out
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And the first delete of a network times out
    And the import is cancelled
    Then the API answers 202
    When the import is let finish
    And the import's workflow has ended
    Then the import reads as cancelled
    And project "acme" holds no network "iberia"
    And no file is staged

  Scenario: A cancelled import keeps a network deleted and added again under its name after its check
    Given a running API whose imports stop in each phase until let go
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is let read its file
    And the import has saved its network
    And the network is deleted and added again under its name between the cancel's check and its delete
    And the import is cancelled
    Then the API answers 202
    When the import is let finish
    And the import's workflow has ended
    Then the import reads as cancelled
    And network "iberia" of "acme" holds only the version added again
    And no file is staged

  Scenario: Cancelling a cancelled import changes nothing
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is cancelled
    And the import is cancelled
    Then the API answers 202
    And the answer reads as a cancelled import with no phase

  Scenario: A finished import is not cancelled, and its network stays
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    And the import is cancelled
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "import-finished"
    When the import is read
    Then the import reads "succeeded" for network "iberia" of "acme" from file "example_3.nc"
    And network "iberia" of "acme" reads back holding what "example_3.nc" holds

  Scenario: A failed import is not cancelled
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "garbage.nc" is uploaded to project "acme" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    And the import is cancelled
    Then the API answers 409
    And the response is served as application/problem+json
    And the problem is a "import-finished"

  Scenario: Cancelling an import nobody submitted is not found
    Given a running API against an empty warehouse
    When import "no-such-import" is cancelled
    Then the API answers 404
    And the response is served as application/problem+json
    And the problem is a "import-not-found"
