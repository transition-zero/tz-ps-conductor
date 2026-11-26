@http_only
Feature: What this server can do
  The server tells a modeller what it can do: whether it keeps the history of each network,
  whether it keeps the measures a run computes, and which network files it reads and
  writes. It answers from the storage it opened and the file packages it installs, not from
  its config. Only the server answers this, so the library has no scenario.

  @own_server
  Scenario: A git warehouse keeps the history of each network and the measures a run computes
    Given an empty git warehouse
    Then the server keeps the history of each network
    And the server keeps the measures a run computes

  @own_server
  Scenario: A JSON warehouse keeps only the current version of each network, and says so
    Given an empty JSON warehouse
    Then the server keeps no history of a network, and says "This storage keeps only the current version of each network."
    And the server keeps the measures a run computes

  Scenario: The server lists the PyPSA file format its file package advertises
    Then the server reads and writes network files
    And the server lists the "pypsa-netcdf" format, titled "PyPSA NetCDF", for PyPSA files ending in ".nc"
    And the server can import and export "pypsa-netcdf" files

  @calliope
  Scenario: The server lists both Calliope formats, and cannot import a model.yaml
    Then the server lists the "calliope-netcdf" format, titled "Calliope NetCDF", for Calliope files ending in ".nc"
    And the server can import and export "calliope-netcdf" files
    And the server lists the "calliope-yaml" format, titled "Calliope model.yaml", for Calliope files ending in ".yaml"
    And the server can neither import nor export "calliope-yaml" files
