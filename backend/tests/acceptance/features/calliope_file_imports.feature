@calliope
Feature: Importing a Calliope model file

  The modeller imports a NetCDF file that Calliope wrote into a project, as a new network
  with the name they give it. Each value goes on the model's Global, a Node, a Tech or a
  TechNode. A model Conductor cannot represent is refused, and the refusal names why.

  Scenario: The national-scale example imports with its nodes, techs and timesteps
    Given a project
    And the Calliope file of the national-scale example
    When the modeller imports the file as network "national"
    Then network "national" counts 1 global, 5 nodes, 8 techs and 7 tech nodes
    And network "national" is listed counting 120 snapshots
    And 4 of the network's techs are transmission techs, and no tech node names one
    And the import warns of nothing

  Scenario: The urban-scale example imports with its custom maths
    Given a project
    And the Calliope file of the urban-scale example
    When the modeller imports the file as network "urban"
    Then network "urban" counts 1 global, 4 nodes, 12 techs and 16 tech nodes
    And network "urban" is listed counting 48 snapshots
    And 5 of the network's techs are transmission techs, and no tech node names one
    And the network's custom maths holds only "additional_math"
    And each tech the file gives a "heat_to_power_ratio" keeps it as undeclared, and no other component holds one
    And the import warns of nothing

  Scenario Outline: A model Conductor cannot represent is refused, naming why
    Given a project
    And a Calliope file of the national-scale example in which <change>
    When the modeller tries to import the file as network "national"
    Then the import is refused as a model Conductor cannot represent, naming <named>
    And the project lists no network "national"

    Examples:
      | change                                                           | named                                   |
      | the time is clustered                                            | "time_cluster"                          |
      | the time is resampled                                            | "resample"                              |
      | the mode is "operate"                                            | "mode" and "operate"                    |
      | a custom-maths parameter varies over timesteps                   | "seasonal_factor"                       |
      | a transmission link's flow_cap_max differs between its two nodes | "flow_cap_max" and "region1_to_region2" |

  Scenario: A model written by another Calliope version imports with a warning naming both versions
    Given a project
    And a Calliope file of the national-scale example in which the Calliope version is "0.6.10"
    When the modeller imports the file as network "national"
    Then network "national" counts 1 global, 5 nodes, 8 techs and 7 tech nodes
    And the import warns only of "0.6.10" and "0.7.0" at "Global.global.calliope_version"

  Scenario: An input no maths declares is kept as undeclared, with a warning
    Given a project
    And a Calliope file of the national-scale example in which an input no maths declares is added
    When the modeller imports the file as network "national"
    Then tech "ccgt" keeps the undeclared "mystery_ratio" as 2.5
    And tech "csp" keeps the undeclared "mystery_ratio" as 3.5
    And the import warns only of "mystery_ratio" at "Tech.ccgt.mystery_ratio" and "Tech.csp.mystery_ratio"

  Scenario: An input no maths declares that varies over timesteps is left out, with a warning
    Given a project
    And a Calliope file of the national-scale example in which an undeclared input varies over timesteps
    When the modeller imports the file as network "national"
    Then no component of the network holds "mystery_series"
    And the import warns only that it left out the value at "Global.global.mystery_series", naming "mystery_series" and "varies over timesteps"
