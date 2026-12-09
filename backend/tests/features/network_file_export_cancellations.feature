# Bound to tests/steps/network_file_export_cancellations.py and run by tests/test_features.py.
# The upload and export steps come from network_file_uploads.py and network_file_exports.py.
#
# "whose exports stop while they write until let go" holds an export in its write step, and
# lets that write read the cancel as the export process does, so a scenario can cancel a
# running export there.

Feature: Cancelling an export

  Scenario: A queued export is cancelled before it starts, and never starts
    Given a running API whose exports wait to be run
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is cancelled
    Then the API answers 202
    And the answer reads as a cancelled export that never started
    And no export is waiting
    When the export's file is downloaded
    Then the API answers 409
    And the problem is a "export-not-succeeded"

  Scenario: An export cancelled while it writes its file stops the write and keeps no file
    Given a running API whose exports stop while they write until let go
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export has begun writing its file
    And the export is cancelled
    Then the API answers 202
    And the answer reads as a cancelled export
    When the export's workflow has ended
    Then the export reads as cancelled
    And the export left nothing in the object store
    And a new export of network "iberia" of "acme" in format "pypsa-netcdf" succeeds

  Scenario: An export waiting behind another is cancelled, and its workflow with it
    Given a running API whose exports stop while they write until let go
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export has begun writing its file
    And network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the second export is cancelled
    Then the API answers 202
    And the second export reads as cancelled, and never started
    And the second export's workflow is cancelled

  Scenario: Cancelling a cancelled export changes nothing
    Given a running API whose exports wait to be run
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is cancelled
    And the export is cancelled
    Then the API answers 202
    And the answer reads as a cancelled export that never started

  Scenario: A succeeded export is not cancelled, and its file still downloads
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the export is cancelled
    Then the API answers 409
    And the problem is a "export-finished"
    When the export's file is downloaded
    Then the API answers 200
    And the response is an "application/x-netcdf" attachment named "iberia.nc"

  Scenario: Cancelling an export nobody submitted is not found
    Given a running API against an empty warehouse
    When export "no-such-export" is cancelled
    Then the API answers 404
    And the problem is a "export-not-found"
