# Bound to tests/steps/sienna_file_import.py and run by tests/test_features.py. The fixture
# tests/fixtures/sienna/c_sys5.json and its series file c_sys5.h5 were written by
# PowerSystems.jl; every other document is built from it by tests/support/sienna_files.py.

Feature: Importing a Sienna system document and its HDF5 series file

  A Sienna system document becomes a Composer network through
  load_network_file("Sienna", path), which finds the series file the document names beside
  it. Over HTTP the series file is a second part of the import request. The thirteen
  modelled types become components, each SingleTimeSeries of one of them becomes a series
  on it, and everything else is carried data. A document Composer cannot hold is refused,
  naming why.

  Scenario: A document and its series file import as a network
    Given a project and a Sienna system document whose HDF5 series file is beside it
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the network has one component per bus, branch, load, generator and storage unit in the document
    And each component's attributes equal the document's, with the units attribute the document gives, and its Sienna id
    And each SingleTimeSeries attached to one of those components is a series on it, holding the numbers the HDF5 file holds
    And each series' association fields other than its values, such as its units system, are input attributes of the component addressed by the series name
    And the network's time axis is the common axis of those series, with their resolution as its resolution

  # Writing the file back is the writer's; here the carried data must hold the series as read.
  Scenario: A series on a carried component is carried with it
    Given a Sienna system document holding a ThermalMultiStart, which Composer does not model, with its own SingleTimeSeries at a different resolution from the load series
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the ThermalMultiStart and its series are carried data
    And the network's time axis is the common axis of the modelled components' series alone
    And the carried series file holds the ThermalMultiStart's series unchanged

  # Schema 0.2.0 has no dynamic inverter type; an AverageConverter, a dynamic inverter's
  # converter, stands in for it.
  Scenario: Parts of the document Composer does not model are carried
    Given a Sienna system document holding an area interchange, a dynamic inverter, a plant association and a Deterministic forecast
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the import log names each carried component type with its count, each carried association table and the number of carried forecasts
    And the import log reports no import warning
    And the carried data holds the carried parts of the document unchanged

  Scenario: A document from an incompatible schema version is refused
    Given a Sienna system document whose schema version the pinned Sienna models do not accept
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "unsupported-schema-version"
    And the refusal names the document's version and the version Composer supports

  Scenario: A document whose series file is missing is refused
    Given a Sienna system document that names a series file which is not present
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "missing-series-file"
    And the refusal names the file the document expects

  Scenario: Series on different time axes refuse import
    Given a Sienna system document whose load series are hourly for one year and whose one wind series is hourly for one week
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "mixed-time-axes"
    And the refusal names the series that disagree

  Scenario: Series at different resolutions refuse import
    Given a Sienna system document whose load series are hourly over one day and whose wind series is at 30 minutes over the same day
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "mixed-time-axes"
    And the refusal names the series that disagree

  Scenario: Two components of one type with the same name refuse import
    Given a Sienna system document holding two ThermalStandard components named "gas-1"
    When the modeller imports the document as a Sienna network
    Then the import is refused with reason "duplicate-component-name"
    And the refusal names the type and the name

  Scenario: Components of different types may share a name
    Given a Sienna system document holding a ThermalStandard named "unit-1" and a ThermalMultiStart named "unit-1"
    When the modeller imports the document as a Sienna network
    Then the import succeeds
    And the network has a ThermalStandard "unit-1" and the carried data holds a ThermalMultiStart "unit-1"

  Scenario: A static document imports and saves without a time axis
    Given a Sienna system document with no series
    When the modeller imports the document as a Sienna network and saves it
    Then the import succeeds and the network has no time axis
    And the imported network validates without a problem

  Scenario Outline: A series file name that is not a basename refuses import
    Given a Sienna system document whose time_series_storage_file is "<value>"
    When the modeller imports the document as a Sienna network
    Then the import is refused with the reason "unreadable_content", and the detail names "<value>"
    And no network is created

    Examples:
      | value            |
      | ../c_sys5.h5     |
      | /tmp/c_sys5.h5   |
      | series/c_sys5.h5 |

  Scenario Outline: An HDF5 series file that points at other files refuses import
    Given a Sienna system document and an HDF5 series file holding <link>
    When the modeller imports the document as a Sienna network
    Then the import is refused with the reason "unreadable_content", and the detail names the link
    And no network is created

    Examples:
      | link                                            |
      | an external link to another HDF5 file           |
      | a virtual dataset mapped from another HDF5 file |

  Scenario: A component of a modelled type that the Sienna models cannot read refuses import
    Given a Sienna system document holding a ThermalStandard "gas-1" whose active_power_limits is a text value
    When the modeller imports the document as a Sienna network
    Then the import is refused with the reason "unreadable_content"
    And the detail names "ThermalStandard", "gas-1" and the power-openapi-models validation error
