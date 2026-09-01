# Bound to tests/steps/api_lifecycle.py and run by tests/test_features.py.
#
# The dispatch network these scenarios build is a single bus "zone_1" carrying a 30 MW
# load and a 100 MW generator priced at 50 per MWh, so the objective is 1500 and the
# generator is dispatched to 30 MW.

Feature: Driving a solve over the HTTP API

  Scenario: From an empty warehouse to an objective and per-component outputs
    Given a running API against an empty warehouse
    When project "acme" is created
    Then the API answers 201
    When network "baseline" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the Location header reads "/projects/acme/networks/baseline"
    And the network body names project "acme" and framework "pypsa"
    When the dispatch components are added to "acme"/"baseline"
    Then every component was created
    When a run is submitted for "acme"/"baseline"
    Then the API answers 202
    And the Location header points at the run
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 1500.0
    And the snapshots are "now"
    And generator "gas" reports a p of 30.0
    And every output series has one value per snapshot

  # p_nom_opt is one number for the whole horizon, not a value per snapshot. It reaches
  # the body only if the solver reads the solved static frame and the projection keeps a
  # field that carries no series; either half alone leaves it absent.
  Scenario: A capacity expansion run reports the capacity the solver chose
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components are added to "acme"/"baseline"
    Then every component was created
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 1800.0
    And generator "gas" reports a p_nom_opt of 30.0

  # A third port is grown per network instance, so no parameter type names p2 and the
  # results projection has to read it off the component. Without that the solver
  # computes the waste-heat flow and the API never reports it.
  Scenario: A three-port link reports the flow on its extra port
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the sector-coupling components are added to "acme"/"baseline"
    Then every component was created
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 1000.0
    And link "electrolyser" reports a p2 of -5.0

  Scenario: A solved series reports one value per snapshot
    Given a running API whose solver reports a p per snapshot for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the snapshots are "now", "later"
    And generator "gas" reports a p of 30.0 then 20.0
    And every output series has one value per snapshot

  # A Location header is a URL, so a name holding a space must arrive encoded. Built by
  # f-string it arrives raw, and a client following it reads a 404 for a network that
  # was created.
  Scenario: A network whose name needs encoding is reachable at its Location
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "north south" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the Location header reads "/projects/acme/networks/north%20south"
    When the Location header is followed
    Then the API answers 200
    And the network body names project "acme" and framework "pypsa"

  Scenario: A component is listed under the plural type it was created with
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the "generators" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing names "gas" with component_type "Generator"

  Scenario: The catalogue gives both spellings of every component type
    Given a running API against an empty warehouse
    When the component types are listed
    Then the API answers 200
    And every entry carries a url_token and a component_type
    And the entry for "buses" names its component type "Bus"

  Scenario: A body naming its type in the singular is accepted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted naming component_type "Bus"
    Then the API answers 201
    And the created body names its type "Bus"

  Scenario: A body naming a different type is refused, naming the type the path meant
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted naming component_type "Generator"
    Then the API answers 422
    And the refusal is a component type mismatch
    And the refusal names "Bus" as the type the path addresses

  Scenario: A network is listed and fetched by project and name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the networks of "acme" are listed
    Then the API answers 200
    And the listing names network "baseline"
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network body names project "acme" and framework "pypsa"

  Scenario: Saving a new version does not move a network's creation time
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    When the network's creation time is remembered
    And the dispatch components are added to "acme"/"baseline"
    And network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports the creation time it was created with

  # Asserted as "saving does not move a network" rather than by naming an order: git
  # dates a commit to the second, so two networks created in one request pair tie on
  # creation time and no order between them is meaningful.
  Scenario: Saving a network does not move it up the listing
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "revision" is created in "acme" on the "pypsa" framework
    And the networks of "acme" are listed
    Then the API answers 200
    And the listing order is remembered
    When the dispatch components are added to "acme"/"baseline"
    And the networks of "acme" are listed
    Then the API answers 200
    And the listing is in the order it was remembered in

  Scenario: The component-type vocabulary is the plural URI spelling
    Given a running API against an empty warehouse
    When the component types are listed
    Then the API answers 200
    And the vocabulary holds "buses", "generators" and "loads"
    And the registry revision is a sha256 digest

  Scenario: A solved value that is not a finite number is left out of the outputs
    Given a running API whose solver reports generator "gas" with a p of "NaN"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the outputs hold no p for generator "gas"

  Scenario: A series holding one value that is not a finite number is left out whole
    Given a running API whose solver reports a p series with a gap for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the outputs hold no p for generator "gas"

  # A solver reports what its frames hold, and those carry the inputs beside the values
  # it solved for. Without the filter a caller cannot tell one from the other.
  Scenario: An attribute the framework calls an input is not reported as a result
    Given a running API whose solver also reports p_max_pu for generator "gas"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And generator "gas" reports a p of 30.0
    And the outputs report no "p_max_pu" for any generator

  Scenario: A component of a type the framework does not declare is left out of the outputs
    Given a running API whose solver reports a component of type "Widget"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the outputs name only types the framework declares
