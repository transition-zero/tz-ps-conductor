# Bound to tests/steps/network_file_exports.py and run by tests/test_features.py.
#
# The export runs as a durable job on the app's own runtime, and writes its file in a
# process of its own. "constraints-in-meta.nc" is generated in the upload steps; it holds
# the constraints "cap" and "share".

Feature: Exporting a network version to a file

  Scenario: An export runs to its end and gives the file
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    Then the API answers 202
    And the Location header points at the export
    And the export reads "queued" for network "iberia" of "acme" in format "pypsa-netcdf"
    When the export is polled until it ends
    Then the export reads "succeeded" for network "iberia" of "acme" in format "pypsa-netcdf"
    When the export's file is downloaded
    Then the API answers 200
    And the response is an "application/x-netcdf" attachment named "iberia.nc"
    And the downloaded file opens in PyPSA holding what "example_3.nc" holds

  Scenario: The file of a network whose name reads as a URL is a NetCDF attachment
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "data:,x" of "acme" is imported from "example_3.nc"
    When network "data:,x" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the export's file is downloaded
    Then the API answers 200
    And the response is an "application/x-netcdf" attachment whose percent-encoded name is "data%3A%2Cx.nc"

  Scenario: The file is gone after a full download
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the export's file is downloaded
    And the export's file is downloaded
    Then the API answers 410
    And the problem is a "export-file-gone"

  Scenario Outline: The file stays after a download that breaks
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the download of the export's file breaks <moment>
    And the export's file is downloaded
    Then the API answers 200
    And the downloaded file opens in PyPSA holding what "example_3.nc" holds

    Examples:
      | moment                             |
      | before the whole file is sent      |
      | as the end of the response is sent |

  Scenario: A PyPSA export keeps the constraints across a new import
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "constraints-in-meta.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the export's file is downloaded
    And the downloaded file is uploaded to project "acme" as network "seville"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "seville" of "acme" from file "iberia.nc"
    And network "seville" of "acme" holds the constraints "cap, share"
    And constraint "cap" of network "seville" of "acme" reads "sum(Generator.p_nom) <= 200" described as "Fleet capacity"

  Scenario: The file of an export that has not succeeded is refused
    Given a running API whose exports wait to be run
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export's file is downloaded
    Then the API answers 409
    And the problem is a "export-not-succeeded"

  Scenario: An export nobody submitted is not found
    Given a running API against an empty warehouse
    When export "no-such-export" is fetched
    Then the API answers 404
    And the problem is a "export-not-found"

  Scenario Outline: A refused export queues nothing
    Given a running API whose exports wait to be run
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "<network>" of "acme" is exported in format "<format>" at version "<version>"
    Then the API answers <status>
    And the problem is a "<slug>"
    And no export is waiting

    Examples:
      | network | format          | version | status | slug                |
      | iberia  | nonesuch-netcdf | current | 422    | unknown-file-format |
      | iberia  | calliope-netcdf | current | 422    | unknown-file-format |
      | nowhere | pypsa-netcdf    | current | 404    | network-not-found   |
      | iberia  | pypsa-netcdf    | v404    | 404    | version-not-found   |
