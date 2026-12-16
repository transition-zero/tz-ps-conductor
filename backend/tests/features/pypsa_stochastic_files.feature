# Bound to tests/steps/pypsa_stochastic_files.py, with wordings from network_dimensions.py
# and pypsa_stochastic_solve.py, and run by tests/test_features.py.
#
# The valley network is built in PyPSA itself, in tests/support/valley_network.py. Its
# stochastic scenarios are "Wet Year 2031" at 0.7 and "Année Sèche" at 0.3. The peaker's
# energy costs 70 per MWh, and 120 in "Année Sèche", where the town's demand is also 0.5
# MW higher in every timestep. The gas price network is the one of
# pypsa_stochastic_solve.feature.
#
# A NetCDF file is the one PyPSA file that holds stochastic scenarios: PyPSA 1.4.0 writes
# none to a folder of CSV files.

Feature: A PyPSA file with stochastic scenarios
  A file's stochastic scenarios become the labels of the network's "scenario" dimension.
  The first one gives each plain value, and another one holds a member only where its
  value differs. An exported file holds PyPSA's own stochastic scenarios again.

  Background:
    Given a scenarios project "acme"

  Scenario: A file PyPSA wrote imports with its stochastic scenarios, weights and members
    Given a file PyPSA wrote of the valley network
    When the file is imported into "acme" as network "valley"
    Then the stored network "valley" holds the labels "wet-year-2031" named "Wet Year 2031" at 0.7 and "ann-e-s-che" named "Année Sèche" at 0.3
    And the stored "valley" Generator "peaker" reads marginal_cost as 70.0
    And the stored "valley" Generator "peaker" reads marginal_cost[scenario=ann-e-s-che] as 120.0
    And the stored "valley" Generator "peaker" reads marginal_cost[scenario=wet-year-2031] as None
    And the stored "valley" Load "town" reads p_set as (2.0, 3.0, 4.0, 3.0)
    And the stored "valley" Load "town" reads p_set[scenario=ann-e-s-che] as (2.5, 3.5, 4.5, 3.5)
    And the stored "valley" Generator "wind" reads marginal_cost as 1.0
    And the stored network "valley" holds 2 members

  Scenario: An imported file solves to the objective PyPSA gives the same file
    Given a file PyPSA wrote of the valley network
    And the file is imported into "acme" as network "valley"
    When the stored network "valley" is solved
    Then the stochastic solve succeeds with the objective PyPSA gives the file

  Scenario: A file PyPSA solved imports with each result as a member of its label
    Given a file PyPSA wrote of the valley network it solved
    When the file is imported into "acme" as network "valley"
    Then the stored network "valley" holds the results of a successful solve with the file's objective
    And the stored "valley" Generator "wind" reads p_nom_opt as None
    And the stored "valley" Generator "wind" holds PyPSA's p_nom_opt and p in "Wet Year 2031" as members of "wet-year-2031"
    And the stored "valley" Generator "wind" holds PyPSA's p_nom_opt and p in "Année Sèche" as members of "ann-e-s-che"

  Scenario: An imported file exports to a file PyPSA reads with the same stochastic scenarios and values
    Given a file PyPSA wrote of the valley network it solved
    And the file is imported into "acme" as network "valley"
    When the stored network "valley" is exported to a PyPSA file
    Then PyPSA reads the exported file with the stochastic scenarios, weights and values of the first file
    And PyPSA reads the exported file with the objective of the first file

  Scenario: A network built in Conductor exports to a file PyPSA reads and solves alike
    Given the gas price network "n" with its stochastic scenarios
    And in "high" the gas price Generator "solar" has a p_max_pu of [0.0, 0.25, 0.5, 0.1]
    And the scenarios network is solved
    When the solved network is exported to a PyPSA file
    Then PyPSA reads the exported file with the stochastic scenarios "Low gas price" at 0.4 and "High gas price" at 0.6
    And in the exported file the Generator "gas" has a marginal_cost of 60.0 in "Low gas price" and 100.0 in "High gas price"
    And in the exported file the Generator "solar" has a p_max_pu of [0.0, 0.5, 1.0, 0.2] in "Low gas price" and [0.0, 0.25, 0.5, 0.1] in "High gas price"
    And the exported file holds the solved network's p_nom_opt and p of Generator "gas" in "Low gas price" as "low" and "High gas price" as "high"
    And the exported file imports again with the solved network's marginal_price of Bus "DE" in "low-gas-price" as "low" and "high-gas-price" as "high"
    And PyPSA solves the exported file to the solved network's objective

  Scenario: A file Conductor exported imports again with keys made from the names
    Given the gas price network "n" with its stochastic scenarios
    And the scenarios network is saved
    And the stored network "n" is exported to a PyPSA file
    When the exported file is imported into "acme" as network "again"
    Then the stored network "again" holds the labels "low-gas-price" named "Low gas price" at 0.4 and "high-gas-price" named "High gas price" at 0.6
    And the stored "again" Generator "gas" reads marginal_cost as 60.0
    And the stored "again" Generator "gas" reads marginal_cost[scenario=high-gas-price] as 100.0

  Scenario: Stochastic scenario names that reduce to one key get keys of their own
    Given a file PyPSA wrote of the valley network with the stochastic scenarios "High Gas" at 0.5, "high-gas" at 0.25 and "HIGH GAS" at 0.25
    When the file is imported into "acme" as network "valley"
    Then the stored network "valley" holds the label keys "high-gas", "high-gas-2", "high-gas-3"
    And the stored "valley" Generator "peaker" reads marginal_cost[scenario=high-gas-3] as 120.0

  Scenario: A member of one stochastic scenario gives no member to a later one
    Given a file PyPSA wrote of the valley network with the stochastic scenarios "low", "high", "mid" and "base" at 0.25 each, where "high" and "base" differ
    When the file is imported into "acme" as network "valley"
    Then the stored network "valley" holds the label keys "low", "high", "mid", "base"
    And the stored "valley" Generator "peaker" holds only the parameters "marginal_cost[scenario=base]", "marginal_cost[scenario=high]"
    And the stored "valley" Load "town" holds only the parameters "p_set", "p_set[scenario=base]", "p_set[scenario=high]"
    And the stored "valley" Generator "peaker" reads marginal_cost as 70.0
    And the stored "valley" Generator "peaker" reads marginal_cost[scenario=high] as 120.0
    When the stored network "valley" is exported to a PyPSA file
    Then PyPSA reads the exported file with the stochastic scenarios, weights and values of the first file

  Scenario: A number set in the first stochastic scenario alone leaves its default as a member
    Given a file PyPSA wrote of the valley network whose wind has a p_nom_max of 100 and a ramp_limit_up of 0.5 in "Wet Year 2031" alone
    When the file is imported into "acme" as network "valley"
    Then the stored "valley" Generator "wind" reads p_nom_max as 100.0
    And the stored "valley" Generator "wind" holds the constant member p_nom_max[scenario=ann-e-s-che] equal to inf
    And the stored "valley" Generator "wind" holds the constant member ramp_limit_up[scenario=ann-e-s-che] equal to nan
    When the stored network "valley" is exported to a PyPSA file
    Then PyPSA reads the exported file with the stochastic scenarios, weights and values of the first file

  Scenario: A file with more stochastic scenarios than the limit is refused and saves nothing
    Given the server takes 2 labels in a dimension at most
    And a file PyPSA wrote of the valley network with the stochastic scenarios "one" at 0.5, "two" at 0.25 and "three" at 0.25
    When the file is imported into "acme" as network "valley"
    Then the file import is refused with InvalidDimensionsError naming "scenario.labels", "3 labels", "2 at most"
    And project "acme" stores no network "valley"

  Scenario: A file whose weights do not sum to 1 is refused and saves nothing
    Given a file of the valley network whose weights are 0.7 and 0.2
    When the file is imported into "acme" as network "valley"
    Then the file import is refused with InvalidNetworkFileError naming "The weights must sum to 1, and they sum to 0.9", "Correct the stochastic scenarios in the file"
    And project "acme" stores no network "valley"

  Scenario: A file with stochastic scenarios and investment periods is refused with a message
    Given a file PyPSA wrote with stochastic scenarios and investment periods
    When the file is imported into "acme" as network "valley"
    Then the file import is refused with InvalidNetworkFileError naming "drops the investment periods"
    And project "acme" stores no network "valley"

  Scenario: A file with a text value that differs between stochastic scenarios is refused at its place
    Given a file PyPSA wrote of the valley network whose peaker is at bus "north" in "Année Sèche"
    When the file is imported into "acme" as network "valley"
    Then the file import is refused with InvalidNetworkFileError naming "Generator.peaker.bus", "differs in the stochastic scenario 'Année Sèche'"
    And project "acme" stores no network "valley"

  Scenario: A network with a curve and stochastic scenarios is refused at the export
    Given the gas price network "n" with its stochastic scenarios
    And the gas price Generator "gas" has a curve for its marginal_cost
    And the scenarios network is saved
    When the stored network "n" is exported to a PyPSA file
    Then the export fails as "network-file-unwritable" with a problem at "Generator.gas.marginal_cost" saying "PyPSA takes no curve on a network with stochastic scenarios"
