Feature: Importing a network from a NetCDF file

  Reading a PyPSA .nc file straight into a conductor Network, without the caller
  having to construct a pypsa object first, and without persisting anything.

  Scenario: a PyPSA NetCDF file becomes a conductor Network
    Given a NetCDF file written by PyPSA holding a network named "small-net"
    And that network has 2 Bus components and 1 Generator component
    When the file is passed to the file-import entrypoint for the "pypsa" framework
    Then a conductor Network named "small-net" is returned
    And it holds 2 Bus components and 1 Generator component

  Scenario: a file whose network has no name loads under the name the caller gives
    Given a NetCDF file written by PyPSA whose network has no name
    When the file is passed to the file-import entrypoint naming the network "given"
    Then a conductor Network called "given" is returned

  Scenario: importing a file persists nothing
    Given a NetCDF file written by PyPSA
    And a warehouse holding no stored networks
    When the file is passed to the file-import entrypoint
    Then the returned Network's version is None
    And the warehouse still holds no stored networks

  Scenario: the file route and the already-loaded route produce the same network
    Given a NetCDF file written by PyPSA
    And the conductor Network produced by loading that file and calling import_network
    When the same file is passed to the file-import entrypoint
    Then the returned Network's model equals the separately-produced one's model

  Scenario: a network with no components imports as an empty network
    Given a NetCDF file written by PyPSA whose network has no components
    When the file is passed to the file-import entrypoint
    Then a conductor Network is returned
    And it holds no components
    And it carries the file's timesteps
    And no error is raised

  Scenario: a missing pypsa extra is reported as a missing extra
    Given an installation where no file importer is registered for "pypsa"
    When a .nc path is passed to the file-import entrypoint for the "pypsa" framework
    Then an ImportError is raised naming the extra that installs it
    And it is not a NetworkLoadError, because no file was read

  Scenario: structured snapshots fail the import rather than importing part of it
    Given a NetCDF file whose snapshots are a pandas MultiIndex
    When the file is passed to the file-import entrypoint
    Then the file loads successfully but the import fails
    And the failure names a time axis of several labels as the reason
    And the failure is not one of the load reason codes, because the load succeeded
    And no conductor Network is returned

  # A file written by a fork of the framework, or a newer version, carries columns the
  # installed one declares no attribute for. They used to vanish: the import walks the
  # declared defaults, so a column outside them was never looked at.
  Scenario: values the framework does not declare are kept, not dropped
    Given a NetCDF file written by PyPSA whose buses carry a column PyPSA does not declare
    When the file is passed to the file-import entrypoint
    Then the bus carries "country" with the value it held in the file
    And the bus is still the framework's own Bus type, not a generic component
    And "country" is not reported as an attribute of the type

  # PyPSA writes a row with an empty name as its placeholder for "unset" - the Carrier
  # that carrier="" refers to. A component needs a name, and one such row used to fail
  # the entire file.
  Scenario: a row with no name is skipped rather than failing the import
    Given a NetCDF file written by PyPSA holding a carrier with an empty name
    When the file is passed to the file-import entrypoint
    Then a conductor Network is returned
    And the named carriers are imported
    And no component has an empty name

  # PyPSA 1.3.0 writes a curve as its own dimensions, named after the component and
  # the attribute. Those are not a component type and must not read as one.
  Scenario: A network carrying a marginal_cost curve keeps it
    Given a NetCDF file whose generator carries a marginal_cost curve
    And the conductor Network produced by loading that file and calling import_network
    When the file is passed to the file-import entrypoint
    Then the generator keeps its p_nom of 400
    And the returned Network's model equals the separately-produced one's model
    And the generator holds the marginal_cost curve

  Scenario: Timesteps the file holds as datetimes are labelled as PyPSA writes them to a CSV
    Given a NetCDF file written by PyPSA whose snapshots are hourly datetimes from "2013-01-01"
    When the file is passed to the file-import entrypoint
    Then the returned Network's timesteps are "2013-01-01 00:00:00" and "2013-01-01 01:00:00"

  Scenario: Timesteps the file holds as text keep their text
    Given a NetCDF file written by PyPSA whose snapshots are the text "2013-01-01T00:00" and "2013-01-01T01:00"
    When the file is passed to the file-import entrypoint
    Then the returned Network's timesteps are "2013-01-01T00:00" and "2013-01-01T01:00"

  # A PyPSA file can hold the numbers a solve produced beside the inputs it produced
  # them from. The import used to keep the inputs and drop every result, so a solved
  # file opened as a network nobody had solved.
  Scenario: A solved file keeps the results of its solve
    Given a NetCDF file written by PyPSA holding a solved network
    When the file is passed to the file-import entrypoint for the "pypsa" framework
    Then the returned Network reports that it succeeded
    And the generator holds the capacity the solver chose
    And the generator holds the output the solver gave it for each hour
    And the returned Network reports the objective the file held

  Scenario: A file nobody solved reports that it never ran
    Given a NetCDF file written by PyPSA
    When the file is passed to the file-import entrypoint
    Then the returned Network reports that it never ran
    And the generator holds no result

  # PyPSA works the per-unit impedances of a line out from the inputs, and does so on any
  # network it prepares, not only one it solves. A consistency check alone fills them in,
  # and a failed solve leaves them behind, so a value under them says nothing about a solve.
  Scenario: A file a consistency check ran on, which nobody solved, reports that it never ran
    Given a NetCDF file written by PyPSA that a consistency check ran on, which nobody solved
    When the file is passed to the file-import entrypoint
    Then the returned Network reports that it never ran
    And the line holds no result

  Scenario: A file whose solve found no answer reports that it never ran
    Given a NetCDF file written by PyPSA whose solve found no answer
    When the file is passed to the file-import entrypoint
    Then the returned Network reports that it never ran
    And the line holds no result
