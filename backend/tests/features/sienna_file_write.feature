# Bound to tests/steps/sienna_file_write.py and run by tests/test_features.py. Documents are
# built from tests/fixtures/sienna/c_sys5.json by tests/support/sienna_files.py. A scenario
# tagged @julia reads the written document with PowerSystems.jl, and is skipped, naming the
# CI job that runs it, where TZ_PS_SIENNA_JULIA names no Julia.

Feature: Writing a Sienna network file

  Network.write_network_file(path) writes a Sienna network back as a system document at
  path and, when it holds series, the HDF5 series file beside it, named after the document.
  Every part of the imported document Composer does not model is written back unchanged.
  The network is validated first, and a write that is refused or fails leaves no file.

  # The document is c_sys5 with a renewable, a Deterministic forecast and a carried
  # ThermalMultiStart with its own series, so each kind of series is written.
  @julia
  Scenario: An imported document round-trips
    Given a Sienna network imported from a document
    When the modeller writes it
    Then the written document validates against the pinned schema
    And PowerSystems.jl reads it with no error
    And every component, attribute, units attribute, Sienna id and series equals the original

  Scenario: A network with no series writes a document with no series file
    Given a Sienna network imported from a document with no series
    When the modeller writes it
    Then the written document's series file entry is null
    And no HDF5 file is written

  # The source document also holds a Deterministic forecast, so "every forecast" holds one.
  Scenario: An edited series is rewritten and the rest of the HDF5 file is not
    Given a Sienna network imported from a document, with one load's demand series patched
    When the modeller writes it
    Then the written HDF5 file holds the patched series for that load
    And every other series and forecast in it equals the original

  # Its carried parts are an area interchange, a dynamic converter, a plant association and
  # a Deterministic forecast; the interchange names the network's two areas by Sienna id.
  Scenario: Carried data, forecasts included, is written unchanged
    Given a Sienna network imported from a document holding carried components, associations and Deterministic forecasts
    When the modeller writes it
    Then the carried data appears in the written document exactly as it was imported
    And the forecasts' values in the written HDF5 file equal the original's
    And its references to kept component ids still resolve

  Scenario: Carried data and source properties survive edits, saves and a restart
    Given a Sienna network imported from a document with a name, a description, a frequency of 50 Hz, forecasts and carried associations, saved
    When the modeller edits a generator's cost and saves, stops Composer, starts it again and writes the network
    Then the written document and HDF5 file hold the carried data and forecasts exactly as imported
    And the written document's name, description and frequency equal the original's
    And the generator's cost in the written document is the edited value

  # The solve is a stand-in solver for Sienna that writes each thermal unit's dispatch.
  Scenario: Carried data survives a solve and a restart
    Given a Sienna network imported from a document holding forecasts and carried associations, saved and solved
    When the modeller stops Composer, starts it again and writes the solved version
    Then the written document and HDF5 file hold the carried data and forecasts exactly as imported
    And the written document holds no output attribute

  # A series row names its owner by Sienna id; the owner's record holds its name.
  Scenario: A renamed component's series rows name it as it now is
    Given a Sienna network imported from a document with a renewable "wind-1" that has a series, saved
    When the modeller renames it to "wind-north", adds a ThermalStandard "gas-9" with a series, saves and writes
    Then the written rows for the renewable name "wind-north" and its original Sienna id
    And the written rows for "gas-9" name its freshly allocated Sienna id

  # Schema 0.2.0 has no scaling factor multiplier; the formulation fixes it. The row's units
  # system and quantity kind are association fields of the same kind.
  Scenario: Series association fields round-trip
    Given a Sienna network imported from a document whose renewable series has its units system and quantity kind
    When the modeller writes it
    Then the written association row equals the original, units system and quantity kind included
    And the written HDF5 values equal the original's

  Scenario: Changing the time axis moves every series without shifting a value
    Given a Sienna network imported from a document whose series start on 2030-01-01 at hourly resolution, saved
    When the modeller sets the time axis to start on 2030-02-01 with the same resolution and length, saves, writes and imports the written file
    Then every series' association row states 2030-02-01 as its initial timestamp and hourly resolution
    And every series' values equal the original's, in the same order

  Scenario: A host with no solver runtime imports, edits, validates and writes a network
    Given a Composer with the Sienna packages installed, no Sienna solver runtime provisioned and no julia on PATH
    When the modeller imports c_sys5, sets a generator's variable cost, validates, saves and writes the network
    Then the import, the save and the write succeed
    And the held network validates without a problem
    And the written document validates against the pinned schema and holds the edited cost

  # power-openapi-models 0.2.0 reads only 0.2.0 on its line, since a pre-release is never
  # compatible, so the version imported at is 0.2.0, the oldest the pin accepts.
  Scenario: A document from an older schema version on the same line is written at that version
    Given a Sienna network imported from a document at an older schema version that the pinned Sienna models accept
    When the modeller writes it
    Then the written document states the schema version it was imported at
    And it validates against that schema version

  Scenario: A network created in Composer writes its own name and no frequency
    Given a Sienna network named "built-here", built in Composer with two ACBus, one Arc, one Line and one ThermalStandard, saved
    When the modeller writes it
    Then the written document's name is "built-here"
    And the written document's frequency is null

  # In schema 0.2.0 a Line names its Arc, which names the buses, so the line references
  # an arc that is missing.
  Scenario: A network with an irregular time axis refuses to write
    Given a Sienna network built in Composer whose time axis has snapshots at 00:00, 01:00 and 03:00
    When the modeller writes it
    Then the write is refused with reason "irregular-time-axis"
    And the refusal names the gap between 01:00 and 03:00
    And no file is written

  Scenario Outline: A write to a target it cannot replace is refused, naming the path
    Given a Sienna network imported from a document with series
    When the modeller writes it to a path that <target>
    Then the write is refused and names the path
    And no document and no HDF5 file is written

    Examples:
      | target                                        |
      | is a directory                                |
      | is an existing read-only file                 |
      | is in a directory the process cannot write to |
      | ends in .H5, the name of its own series file  |

  Scenario: A write to an existing file replaces it
    Given a Sienna network imported from a document with series, and a writable file at the target path that holds other content
    When the modeller writes the network to that path
    Then the file at the path holds the written document
    And the HDF5 file beside it holds the network's series

  Scenario: A write that fails part-way leaves neither file
    Given a Sienna network imported from a document with series, and an empty target directory
    When the modeller writes it into that directory and the HDF5 write fails part-way
    Then the write is refused
    And the target directory is still empty

  Scenario: A network with a validation problem refuses to write
    Given a Sienna network whose validate() reports a line referencing a missing bus
    When the modeller writes it
    Then the write is refused and names the problem
    And no file is written

  Scenario: Components created in Composer get fresh ids
    Given a Sienna network imported from a document whose highest Sienna id is 40, with one ThermalStandard added in Composer
    When the modeller writes it
    Then the added component has Sienna id 41 in the written document
    And every imported component keeps its original id

  Scenario: Fresh ids are allocated above carried ids too
    Given a Sienna network imported from a document whose highest modelled id is 40 and whose highest carried id is 55, with one ThermalStandard added in Composer
    When the modeller writes it
    Then the added component has Sienna id 56 in the written document

  Scenario: A freed Sienna id is never reused
    Given a Sienna network imported from a document whose highest Sienna id is 40, held by a ThermalStandard "gas-40" that no carried data references, saved
    When the modeller deletes "gas-40" and saves, stops Composer and starts it again, adds a ThermalStandard "gas-new" and saves, and writes the latest version
    Then "gas-new" has Sienna id 41 from the time it is added, and in the written document
    And no component in the written document has Sienna id 40

  Scenario: Every write of one version gives the same Sienna ids
    Given a Sienna network imported from a document whose highest Sienna id is 40, with a ThermalStandard "gas-new" added in Composer and saved
    When the modeller writes that version to two paths, one after the other
    Then both written documents give every component the same Sienna id
    And "gas-new" has Sienna id 41 in both
