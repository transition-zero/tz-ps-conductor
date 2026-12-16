# Bound to tests/steps/network_file_exports.py and run by tests/test_features.py.
#
# The export runs as a durable job on the app's own runtime, and writes its file in a
# process of its own. "constraints-in-meta.nc" is generated in the upload steps; it holds
# the constraints "cap" and "share". The notebook network, on Calliope, is "baseline" of
# "acme": calliope_constraints.feature describes it. Its demand needs 48000 over ac, so a
# cap of 47000 leaves demand unmet, at the high cost that ensure_feasibility gives it.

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

  Scenario: A PyPSA export holds the stochastic scenarios, values and results of the file imported
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "valley" of "acme" is imported from "stochastic-solved.nc"
    When network "valley" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    Then the export reads "succeeded" for network "valley" of "acme" in format "pypsa-netcdf"
    When the export's file is downloaded
    Then the API answers 200
    And the downloaded file opens in PyPSA holding the stochastic scenarios, values and results of "stochastic-solved.nc"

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

  Scenario: An export says whether its file is still there
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    Then the export reads that its file is there
    When the export's file is downloaded
    Then the API answers 200
    When the export is fetched
    Then the export reads "succeeded" for network "iberia" of "acme" in format "pypsa-netcdf"
    And the export reads that its file is gone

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

  Scenario: A PyPSA export keeps the description and the derived values across a new import
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    And network "iberia" of "acme" is imported from "example_3.nc"
    When network "iberia" of "acme" is described as "The Iberian grid"
    Then the API answers 200
    When the derived values of network "iberia" of "acme" are replaced with [{"name": "fleet", "expression": "sum(Generator.p_nom)", "unit": "MW", "description": "The whole fleet"}]
    Then the API answers 200
    When network "iberia" of "acme" is exported in format "pypsa-netcdf"
    And the export is polled until it ends
    And the export's file is downloaded
    And the downloaded file is uploaded to project "acme" as network "seville"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "seville" of "acme" from file "iberia.nc"
    When network "seville" of "acme" is fetched
    Then the network reports description "The Iberian grid"
    And the network reports the derived values [{"name": "fleet", "expression": "sum(Generator.p_nom)", "unit": "MW", "description": "The whole fleet"}]

  @calliope
  Scenario: A Calliope export solves to Conductor's answer and keeps the constraints across a new import
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    And Global ensure_feasibility true
    When the constraints of the network are replaced with [{"name": "delivered", "expression": "sum(Tech[techs=\"ac\", nodes=\"region2\"].flow_out) <= 47000", "description": "At most 47000 over ac"}]
    Then the API answers 200
    When a client submits a run for the Calliope network and polls it to completion
    Then the Calliope run succeeds
    When network "baseline" of "acme" is exported in format "calliope-netcdf"
    And the export is polled until it ends
    Then the export reads "succeeded" for network "baseline" of "acme" in format "calliope-netcdf"
    When the export's file is downloaded
    Then the API answers 200
    And the response is an "application/x-netcdf" attachment named "baseline.nc"
    And the downloaded file solves in Calliope to the objective of the Calliope run
    When the downloaded file is uploaded to project "acme" as network "copy" in format "calliope-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "copy" of "acme" from file "baseline.nc" in format "calliope-netcdf"
    And network "copy" of "acme" holds the constraints "delivered"
    And constraint "delivered" of network "copy" of "acme" reads "sum(Tech[techs="ac", nodes="region2"].flow_out) <= 47000" described as "At most 47000 over ac"

  @calliope
  Scenario: A Calliope export fails when a constraint does not resolve on Calliope
    Given the notebook network with its demand as a series, as the two-region notebook builds it
    When the constraints of the network are replaced with [{"name": "ghost", "expression": "sum(TechNode[techs=\"ghost\"].flow_cap) <= 5"}]
    Then the API answers 200
    When network "baseline" of "acme" is exported in format "calliope-netcdf"
    And the export is polled until it ends
    Then the export failed as "network-file-unwritable" with an error naming "constraints.ghost.expression: The constraint holds no decision variable"
    And the export's problems are located at "constraints.ghost.expression"
    And every problem of the export says what to do next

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
