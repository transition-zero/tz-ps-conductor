# Bound to tests/steps/calliope_file_import.py and run by tests/test_features.py. The
# fixtures under tests/fixtures/calliope/ are written by ci_scripts/build_calliope_fixtures.py.

@calliope
Feature: Importing a Calliope model from a NetCDF file or a model.yaml

  A Calliope model written with to_netcdf() becomes a Conductor Network through
  load_network_file("calliope", path), with no Calliope code. Each value is placed on
  Global, Node, Tech or TechNode, and a model Conductor cannot represent is refused,
  naming why. A model.yaml is read by Calliope itself, which the reader's yaml extra
  installs, and becomes the same network as the NetCDF file Calliope writes from it.

  Scenario: national_scale imports with the known counts
    Given the committed Calliope fixture "national_scale.nc"
    When the Calliope file is loaded with load_network_file
    Then the imported network holds 1 Global, 5 Node, 8 Tech (4 transmission) and 7 TechNode over 120 timesteps
    And no imported TechNode names a transmission tech
    And the imported network validates with no problem

  Scenario: urban_scale imports with the known counts and its custom maths
    Given the committed Calliope fixture "urban_scale.nc"
    When the Calliope file is loaded with load_network_file
    Then the imported network holds 1 Global, 4 Node, 12 Tech (5 transmission) and 16 TechNode over 48 timesteps
    And the imported Global's math holds one entry, "additional_math", with content
    And heat_to_power_ratio is unmapped on each component the file indexes it at, and on no other
    And the imported network validates with no problem

  Scenario Outline: A model Conductor cannot represent is refused by name
    Given a copy of the Calliope fixture "national_scale.nc" in which <change>
    When the Calliope file is loaded with load_network_file
    Then NetworkLoadError is raised naming <named>
    And no imported network is created

    Examples:
      | change                                                           | named                                   |
      | config.init.time_cluster is set                                  | "time_cluster"                          |
      | config.init.resample is set                                      | "resample"                              |
      | config.init.mode is "operate"                                    | "mode" and "operate"                    |
      | a custom-maths parameter varies over timesteps                   | "seasonal_factor"                       |
      | the file is named model.json                                     | "'.json'"                               |
      | a transmission link's flow_cap_max differs between its two nodes | "flow_cap_max" and "region1_to_region2" |

  Scenario: A model for another Calliope version imports with a warning naming both versions
    Given a copy of the Calliope fixture "national_scale.nc" in which calliope_version is "0.6.10"
    When the Calliope file is loaded with load_network_file
    Then the imported network validates with no problem
    And the import warns at Global.global.calliope_version naming "0.6.10" and "0.7.0"

  Scenario: An input nothing declares imports into unmapped with a warning
    Given a copy of the Calliope fixture "national_scale.nc" in which an input no maths declares is added
    When the Calliope file is loaded with load_network_file
    Then the imported network validates with no problem
    And "mystery_ratio" is unmapped on Tech "ccgt" as 2.5
    And the import warns at Tech.ccgt.mystery_ratio naming "mystery_ratio"

  Scenario: An input nothing declares that varies over timesteps is left out with a warning
    Given a copy of the Calliope fixture "national_scale.nc" in which an undeclared input varies over timesteps
    When the Calliope file is loaded with load_network_file
    Then the imported network validates with no problem
    And no component holds "mystery_series"
    And the import warns at Global.global.mystery_series naming "mystery_series"

  Scenario: An imported Calliope network accepts a pandas Series on the same dates
    Given the committed Calliope fixture "national_scale.nc"
    And the Calliope file is loaded with load_network_file
    When a pandas Series over pd.date_range("2005-01-01", periods=120, freq="h") is set on TechNode "csp@region1_1"'s source_use_max
    Then the Series write succeeds

  Scenario: A model.yaml imports to the same network as its NetCDF
    Given Calliope's national_scale model.yaml with the committed series, and the committed national_scale.nc
    When each is loaded with load_network_file("calliope", path)
    Then both networks hold the same components and attribute values
