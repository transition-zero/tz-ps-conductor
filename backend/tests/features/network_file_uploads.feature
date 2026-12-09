# Bound to tests/steps/network_file_uploads.py and run by tests/test_features.py.
#
# An upload is accepted as an import job: the file is staged under the storage root and
# the import waits, queued, for the job that runs it. Nothing here runs that job; the
# scenarios that would dispatch one hold it back.
#
# "big.nc" is generated, one byte over the limit the refusals run with; example_3.nc is
# well under it.

Feature: Uploading a network file as an import

  Scenario: An uploaded file is staged and its import is queued
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "seville" in format "pypsa-netcdf"
    Then the API answers 202
    And the Location header points at the import
    And the import reads "queued" for network "seville" of "acme" from file "example_3.nc"
    And the staged file holds the bytes of "example_3.nc"

  Scenario: A queued import reads back by its id
    Given a running API whose imports wait to be run
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "seville" in format "pypsa-netcdf"
    And the import is fetched
    Then the API answers 200
    And the import reads "queued" for network "seville" of "acme" from file "example_3.nc"

  Scenario: An import nobody submitted is not found
    Given a running API against an empty warehouse
    When import "no-such-import" is fetched
    Then the API answers 404
    And the problem is a "import-not-found"

  Scenario Outline: A refused upload stages nothing
    Given a running API whose imports take at most 200000 bytes
    And project "acme" exists for uploads
    And project "acme" holds an empty network "taken"
    When "<file>" is uploaded to project "<project>" as network "<network>" in format "<format>"
    Then the API answers <status>
    And the problem is a "<slug>"
    And no file is staged

    Examples:
      | file         | project | network | format          | status | slug                |
      | example_3.nc | acme    | taken   | pypsa-netcdf    | 409    | network-exists      |
      | example_3.nc | acme    | seville | nonesuch-netcdf | 422    | unknown-file-format |
      | example_3.nc | acme    | seville | pypsa           | 422    | unknown-file-format |
      | example_3.nc | nowhere | seville | pypsa-netcdf    | 404    | project-not-found   |
      | big.nc       | acme    | seville | pypsa-netcdf    | 413    | file-too-large      |

  Scenario: A format the server cannot import over HTTP is refused as unknown
    Given an installed file package that advertises a format "example-yaml" whose class only reads files that name other files
    And a running API whose imports take at most 200000 bytes
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "seville" in format "example-yaml"
    Then the API answers 422
    And the problem is a "unknown-file-format"
    And no file is staged

  Scenario: A format whose framework the server does not register is refused
    Given an installed file package that advertises a format "example-netcdf" whose class only reads
    And a running API whose imports take at most 200000 bytes
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "seville" in format "example-netcdf"
    Then the API answers 422
    And the problem is a "unknown-framework"
    And no file is staged

  # The staged file takes the named format's file extension, so a name that ends otherwise
  # would reach the reader renamed. A model.yaml must never reach the Calliope reader,
  # which follows the imports and file paths that a model.yaml names, anywhere on disk.
  Scenario Outline: A file whose name does not end as its format does is refused
    Given a running API whose imports take at most 200000 bytes
    And project "acme" exists for uploads
    When "<file>" is uploaded to project "acme" as network "seville" in format "<format>"
    Then the API answers 415
    And the problem is a "unsupported-media-type"
    And the problem detail says '<file>' is not a <extension> file
    And no file is staged

    Examples:
      | file       | format          | extension |
      | model.yaml | calliope-netcdf | .nc       |
      | Model.YML  | pypsa-netcdf    | .nc       |

  # Proves the refusal reads the named format's own extension, and does not test for NetCDF.
  Scenario: A NetCDF file sent as a format that reads another extension is refused
    Given an installed file package that advertises a format "example-parquet" for framework "PyPSA" whose class only reads
    And a running API whose imports take at most 200000 bytes
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "seville" in format "example-parquet"
    Then the API answers 415
    And the problem is a "unsupported-media-type"
    And the problem detail says 'example_3.nc' is not a .parquet file
    And no file is staged

  Scenario: A file of exactly the limit is accepted
    Given a running API whose imports take at most 135000 bytes
    And project "acme" exists for uploads
    When a file of 135000 bytes is uploaded to project "acme" as network "seville" in format "pypsa-netcdf"
    Then the API answers 202

  Scenario: A file one byte over the limit is refused
    Given a running API whose imports take at most 135000 bytes
    And project "acme" exists for uploads
    When a file of 135001 bytes is uploaded to project "acme" as network "seville" in format "pypsa-netcdf"
    Then the API answers 413
    And no file is staged

  Scenario: A body that is not a multipart form is refused
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When the bytes of "example_3.nc" are sent to project "acme" as network "seville" without a form
    Then the API answers 415
    And the problem is a "unsupported-media-type"
    And no file is staged

  Scenario: A form with no file part is refused
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When a form with no file part is sent to project "acme" as network "seville"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal names the field "body.file"
    And no file is staged

  Scenario: A file named with the NUL character is refused
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When a file named with the NUL character is uploaded to project "acme" as network "seville"
    Then the API answers 422
    And the problem is a "validation-failed"
    And the refusal names the field "body.file"
    And no file is staged

  Scenario Outline: A name a URL cannot carry is refused before the upload
    Given a running API against an empty warehouse
    And project "acme" exists for uploads
    When "example_3.nc" is uploaded to project "acme" as network "<network>" in format "pypsa-netcdf"
    Then the API answers 422
    And the refusal names the field "query.name"
    And no file is staged

    Examples:
      | network   |
      | north/sud |
      | ..        |
