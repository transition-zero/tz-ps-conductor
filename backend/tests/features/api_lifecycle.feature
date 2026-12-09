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
    And the Location header reads "/api/projects/acme/networks/baseline"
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
    And every output is one number or one value per snapshot

  # p_nom_opt is one number for the whole horizon, not a value per snapshot.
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

  # 20 MW of the generator is already built at a capital cost of 10, so the objective
  # constant is 200, and 30 MW at 50 per MWh plus 30 MW built at 10 is a total of 1800.
  Scenario: The objective holds the capital cost of the capacity already built
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the expansion components with capacity already built are added to "acme"/"baseline"
    Then every component was created
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And the objective is 1800.0
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports an objective of 1600.0 in its metadata
    And the network reports an objective constant of 200.0 in its metadata

  Scenario: A capacity solved over two snapshots is one number beside the series
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework with timesteps "now, later"
    And the expansion components are added to "acme"/"baseline"
    Then every component was created
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the run's results are read
    Then the API answers 200
    And generator "gas" reports a p_nom_opt of 30.0
    And generator "gas" reports a p of 30.0 then 30.0
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 200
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
    And every output is one number or one value per snapshot

  # A Location header is a URL, so a name holding a space must arrive encoded. Built by
  # f-string it arrives raw, and a client following it reads a 404 for a network that
  # was created.
  Scenario: A network whose name needs encoding is reachable at its Location
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "north south" is created in "acme" on the "pypsa" framework
    Then the API answers 201
    And the Location header reads "/api/projects/acme/networks/north%20south"
    When the Location header is followed
    Then the API answers 200
    And the network body names project "acme" and framework "pypsa"

  Scenario: A component is listed under the plural type it was created with
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the "generators" of "acme"/"baseline" are listed
    Then the API answers 200
    And the listing names "gas" with component_type "Generator"

  Scenario: A body naming its type in the singular is accepted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted naming component_type "Bus"
    Then the API answers 201
    And the created body names its type "Bus"

  Scenario: Creating a component answers the component it created
    Given a running API against an empty warehouse
    And network "baseline" of project "acme" holds bus "zone_1"
    When a generator "gas" on bus "zone_1" with a p_nom of 100 is created in "acme"/"baseline"
    Then the API answers 201
    And the body names "gas" with component_type "Generator", bus "zone_1" and p_nom 100

  Scenario: Creating a component with a curve in its body stores the curve
    Given a running API against an empty warehouse
    And network "baseline" of project "acme" holds bus "zone_1"
    When a generator "gas" on bus "zone_1" with a p_nom of 100 and a capital_cost of {"0": 0.0, "100": 4000.0} is created in "acme"/"baseline"
    Then the API answers 201
    And the body names "gas" with a capital_cost of {"0.0": 0.0, "100.0": 4000.0}
    And network "baseline" of project "acme" holds a capital_cost curve on generator "gas" through (0.0, 0.0) and (100.0, 4000.0)

  Scenario Outline: A create in the media type "<media_type>" is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted in "<media_type>"
    Then the API answers 415
    And the problem is a "unsupported-media-type"
    And the response is served as application/problem+json

    Examples:
      | media_type              |
      | text/plain              |
      | application/vnd.x+json  |

  Scenario: A malformed body in an unsupported media type is refused for the media type
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a malformed body is posted in "application/vnd.x+json"
    Then the API answers 415
    And the problem is a "unsupported-media-type"
    And the response is served as application/problem+json

  Scenario: A create whose media type carries a charset is accepted
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted in "application/json; charset=utf-8"
    Then the API answers 201
    And the response is served as application/json

  Scenario: A body naming a different type is refused, naming the type the path meant
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When a bus named "zone_9" is posted naming component_type "Generator"
    Then the API answers 422
    And the problem is a "component-type-mismatch"
    And the refusal names "Bus" as the type the path addresses

  Scenario: A network is listed and fetched by project and name
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the networks of "acme" are listed
    Then the API answers 200
    And the listing names network "baseline"
    And the listing reports network "baseline" with status "not_run"
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network body names project "acme" and framework "pypsa"
    And the network reports status "not_run" and no metadata from a solve

  # The default warehouse keeps one version, so the history it can offer is that one.
  Scenario: A network's versions are listed, ending at the current one
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    When the versions of network "baseline" of "acme" are listed
    Then the API answers 200
    And the version listing ends at the version just fetched
    And no version names a run that authored it

  Scenario: The components of a named version are listed
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    When the generators of that same version are listed by id
    Then the API answers 200
    And the listing names "gas" with component_type "Generator"

  Scenario: A network that has not been solved reports no results
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When the results of network "baseline" of "acme" are fetched
    Then the API answers 409
    And the problem is a "network-not-solved"

  Scenario: A solved network reports its results without naming a run
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the results of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results name the run that wrote them
    And generator "gas" reports a p of 7.0

  Scenario: A solved version named explicitly reports its results
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the results of the version the run authored of network "baseline" of "acme" are fetched
    Then the API answers 200
    And the results name the run that wrote them
    And generator "gas" reports a p of 7.0

  # The change a person notices: a successful solve moves the current version, so the
  # network reads back as the solve rather than as the input that was solved.
  Scenario: A solved network reads back as the solve without naming a version
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network body is the version the run authored

  Scenario: A solved network reports its solve's metadata when listed and when fetched
    Given a running API whose solver reports generator "gas" with a p of "7"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When the networks of "acme" are listed
    Then the API answers 200
    And the listing reports network "baseline" with an objective of 1500.0 in its metadata
    When network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports an objective of 1500.0 in its metadata

  Scenario: A version that does not exist is refused
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When version "no-such-version" of network "baseline" of "acme" is fetched by id
    Then the API answers 404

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

  Scenario: The version an infeasible run authors reports that it was infeasible
    Given a running API whose solver refuses the model as "infeasible"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run failed
    When the version the run authored of network "baseline" of "acme" is fetched
    Then the API answers 200
    And the network reports status "infeasible" and no metadata from a solve

  Scenario: A component of a type the framework does not declare is left out of the outputs
    Given a running API whose solver reports a component of type "Widget"
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    And the run's results are read
    Then the API answers 200
    And the outputs name only types the framework declares

  # A curve is written in the component body, the same way a scalar is, so a
  # client sets one over HTTP without reaching for a second endpoint.
  Scenario: a piecewise curve is written and read back over HTTP
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And a generator carrying a capital_cost curve is added to "acme"/"baseline"
    Then the API answers 201
    And the created body carries the capital_cost curve
    When the "generators" of "acme"/"baseline" are listed
    Then the listed generator carries the same capital_cost curve

  # PyPSA 1.3.0 added scheduled maintenance. A modeller sets it in the component
  # body like any other attribute, so nothing new is needed to reach it.
  Scenario: the maintenance attributes are written and read back over HTTP
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And a generator carrying the maintenance attributes is added to "acme"/"baseline"
    Then the API answers 201
    And the created body carries the maintenance attributes
    When the "generators" of "acme"/"baseline" are listed
    Then the listed generator carries the same maintenance attributes

  Scenario: A project is created, read, described and deleted
    Given a running API against an empty warehouse
    When project "acme" is created
    Then the API answers 201
    And the Location header reads "/api/projects/acme"
    When project "acme" is fetched
    Then the API answers 200
    When project "acme" is described as "2030 pathways"
    Then the API answers 200
    And the project reports description "2030 pathways"
    When project "acme" is fetched
    Then the project reports description "2030 pathways"
    When project "acme" is deleted
    Then the API answers 204
    When project "acme" is fetched
    Then the API answers 404

  # Git dates a commit to the second, so the description waits for the next second or
  # its update time could not move.
  Scenario: Describing a project moves its update time and not its creation time
    Given a running API against an empty warehouse
    When project "acme" is created
    Then the API answers 201
    And the project reports equal creation and update times
    When the project's times are remembered
    And the clock passes a whole second
    And project "acme" is described as "2030 pathways"
    Then the API answers 200
    And the project reports the creation time it was created with
    And the project reports an update time later than the one remembered

  Scenario: A project holding networks refuses deletion
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And project "acme" is deleted
    Then the API answers 409
    And the problem is a "project-has-networks"

  Scenario Outline: A deleted network is gone on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And network "baseline" of "acme" is deleted
    Then the API answers 204
    When network "baseline" of "acme" is fetched
    Then the API answers 404
    And the problem is a "network-not-found"
    When the networks of "acme" are listed
    Then the API answers 200
    And the listing names no network

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Deleting a network that does not exist is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "ghost" of "acme" is deleted
    Then the API answers 404
    And the problem is a "network-not-found"

  Scenario: Deleting a network of a project that does not exist is refused
    Given a running API against an empty warehouse
    When network "baseline" of "ghost" is deleted
    Then the API answers 404
    And the problem is a "project-not-found"

  Scenario Outline: A project emptied of its networks deletes on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And project "acme" is deleted
    Then the API answers 409
    When network "baseline" of "acme" is deleted
    Then the API answers 204
    When project "acme" is deleted
    Then the API answers 204
    When project "acme" is fetched
    Then the API answers 404

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A project deletes with its networks when asked on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"baseline"
    And network "peak" is created in "acme" on the "pypsa" framework
    And the dispatch components are added to "acme"/"peak"
    And a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When a run is submitted for "acme"/"peak"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When project "acme" is deleted
    Then the API answers 409
    And the problem is a "project-has-networks"
    When project "acme" is deleted with its networks
    Then the API answers 204
    When project "acme" is fetched
    Then the API answers 404
    When network "baseline" of "acme" is fetched
    Then the API answers 404
    When network "peak" of "acme" is fetched
    Then the API answers 404
    When the results of every run submitted are read
    Then each answers 409 with a "results-expired"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: A project holding networks refuses deletion when cascade is false
    Given a running API against an empty warehouse
    When project "acme" is created
    And network "baseline" is created in "acme" on the "pypsa" framework
    And project "acme" is deleted with cascade "false"
    Then the API answers 409
    And the problem is a "project-has-networks"

  Scenario: A cascade that is not a boolean is refused
    Given a running API against an empty warehouse
    When project "acme" is created
    And project "acme" is deleted with cascade "sometimes"
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario Outline: A deleted network's run answers that its results expired on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When network "baseline" of "acme" is deleted
    Then the API answers 204
    When the run's results are read
    Then the API answers 409
    And the problem is a "results-expired"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: Describing a project that does not exist is refused
    Given a running API against an empty warehouse
    When project "ghost" is described as "2030 pathways"
    Then the API answers 404
    And the problem is a "project-not-found"

  # Git dates a commit to the second, so the clock passes one before the rename.
  Scenario Outline: A renamed project is read under its new name on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And the project's times are remembered
    And project "acme" is described as "2030 pathways"
    And network "baseline" is created in "acme" on the "pypsa" framework
    And the clock passes a whole second
    And project "acme" is renamed to "zenith"
    Then the API answers 200
    And the project body names "zenith"
    And the Content-Location header reads "/api/projects/zenith"
    And the response carries no ETag
    And the project reports description "2030 pathways"
    And the project reports the creation time it was created with
    And the project reports an update time later than the one remembered
    When project "zenith" is fetched
    Then the API answers 200
    And the project body names "zenith"
    When the networks of "zenith" are listed
    Then the API answers 200
    And the listing names network "baseline"
    And every listed network names project "zenith"
    When project "acme" is fetched
    Then the API answers 404
    And the problem is a "project-not-found"
    When the networks of "acme" are listed
    Then the API answers 404
    And the problem is a "project-not-found"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A name and a description change in one request on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And project "acme" is described as "2030 pathways" under the name "zenith"
    Then the API answers 200
    And the project body names "zenith"
    And the Content-Location header reads "/api/projects/zenith"
    And the project reports description "2030 pathways"
    When project "zenith" is fetched
    Then the project reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  # A second passes first, so a write would move the update time on either backend.
  Scenario Outline: The current name alone changes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And the project's times are remembered
    And the clock passes a whole second
    And project "acme" is renamed to "acme"
    Then the API answers 200
    And the project body names "acme"
    And the response carries no Content-Location
    And the project reports the times remembered

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: The description a project already holds changes nothing on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And project "acme" is described as "2030 pathways"
    And the project's times are remembered
    And the clock passes a whole second
    And project "acme" is described as "2030 pathways"
    Then the API answers 200
    And the response carries no Content-Location
    And the project reports the times remembered

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: The current name with a description is a description change on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And project "acme" is described as "2030 pathways" under the name "acme"
    Then the API answers 200
    And the project body names "acme"
    And the response carries no Content-Location
    And the project reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  # The contract types `name` as a string, so a null is outside it; the server reads one
  # as the field left out.
  Scenario: A null name with a description is a description change
    Given a running API against an empty warehouse
    When project "acme" is created
    And project "acme" is described as "2030 pathways" with a null name
    Then the API answers 200
    And the project body names "acme"
    And the response carries no Content-Location
    And the project reports description "2030 pathways"

  Scenario Outline: Changing a project with an empty body is refused and keeps the stored one on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When project "acme" is created
    And project "acme" is described as "2030 pathways"
    And project "acme" is changed with an empty body
    Then the API answers 422
    And the problem is a "validation-failed"
    When project "acme" is fetched
    Then the project body names "acme"
    And the project reports description "2030 pathways"

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario Outline: A run solved before a rename still reports its results on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When a run is submitted for "acme"/"baseline"
    And the run is polled until it reaches a terminal state
    Then the run succeeded
    When project "acme" is renamed to "zenith"
    Then the API answers 200
    When the run's results are read
    Then the API answers 200
    And the objective is 1500.0
    And generator "gas" reports a p of 30.0

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: The project listing pages and reports a total
    Given a running API against an empty warehouse
    When project "alpha" is created
    And project "beta" is created
    And project "gamma" is created
    And the first 2 projects are listed
    Then the API answers 200
    And the listing reports 3 projects in total
    And the listing holds 2 projects
    And every listed project reports its creation and update times

  Scenario Outline: A paging query outside its bounds is refused
    Given a running API against an empty warehouse
    When the projects are listed with "<query>"
    Then the API answers 422
    And the problem is a "validation-failed"

    Examples:
      | query     |
      | limit=0   |
      | limit=201 |
      | offset=-1 |

  Scenario: The unassigned project is addressed as _unassigned
    Given a running API against an empty warehouse
    When project "_unassigned" is fetched
    Then the API answers 404
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    Then the API answers 201
    And the Location header reads "/api/projects/_unassigned/networks/baseline"
    And the network body names project "_unassigned" and framework "pypsa"
    When the dispatch components are added to "_unassigned"/"baseline"
    Then every component was created
    When project "_unassigned" is fetched
    Then the API answers 200
    And the project body names "_unassigned"
    When the networks of "_unassigned" are listed
    Then the API answers 200
    And the listing names network "baseline"
    And every listed network names project "_unassigned"
    When network "baseline" of "_unassigned" is fetched
    Then the API answers 200
    And the network body names project "_unassigned" and framework "pypsa"
    When a run is submitted for "_unassigned"/"baseline"
    Then the API answers 202
    And the run names project "_unassigned"
    When the run is polled until it reaches a terminal state
    Then the run succeeded
    And the run names project "_unassigned"
    And no response named the project by its stored empty name

  Scenario: A project cannot be created under the unassigned project's name
    Given a running API against an empty warehouse
    When project "_unassigned" is created
    Then the API answers 422
    And the problem is a "validation-failed"

  Scenario: The unassigned project takes a description
    Given a running API against an empty warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    And project "_unassigned" is described as "2030 pathways"
    Then the API answers 200
    And the project body names "_unassigned"
    And the project reports description "2030 pathways"
    And no response named the project by its stored empty name

  Scenario Outline: The unassigned project is renamed with its networks on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    Then the API answers 201
    When project "_unassigned" is renamed to "Legacy"
    Then the API answers 200
    And the project body names "Legacy"
    And the Content-Location header reads "/api/projects/Legacy"
    When the networks of "Legacy" are listed
    Then the listing names network "baseline"
    When network "baseline" of "_unassigned" is fetched
    Then the API answers 404

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: The unassigned project is deleted with its networks
    Given a running API against an empty warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    Then the API answers 201
    When project "_unassigned" is deleted with its networks
    Then the API answers 204
    When network "baseline" of "_unassigned" is fetched
    Then the API answers 404

  Scenario: The unassigned project holding networks refuses deletion without cascade
    Given a running API against an empty warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    Then the API answers 201
    When project "_unassigned" is deleted
    Then the API answers 409
    And the problem is a "project-has-networks"

  Scenario: A network created in an absent unassigned project creates it
    Given a running API against an empty warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    Then the API answers 201
    When the projects are listed
    Then listed project "_unassigned" counts 1 network

  Scenario: A network copied into an absent unassigned project creates it
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline" with the dispatch components
    When network "baseline" of "acme" is copied as "loose" into "_unassigned"
    Then the API answers 201
    When the projects are listed
    Then listed project "_unassigned" counts 1 network

  Scenario: A network imported into an absent unassigned project creates it
    Given a running API against an empty warehouse
    When "example_3.nc" is uploaded to project "_unassigned" as network "iberia" in format "pypsa-netcdf"
    And the import is polled until it ends
    Then the import reads "succeeded" for network "iberia" of "_unassigned" from file "example_3.nc"
    When the projects are listed
    Then listed project "_unassigned" counts 1 network

  Scenario Outline: A warehouse nothing has touched lists no project on a <backend> warehouse
    Given a running API against an empty <backend> warehouse
    When the projects are listed
    Then the API answers 200
    And the project listing is empty

    Examples:
      | backend     |
      | versioned   |
      | unversioned |

  Scenario: The unassigned project keeps its times while it is listed and fetched
    Given a running API against an empty warehouse
    When network "baseline" is created in "_unassigned" on the "pypsa" framework
    And the projects are listed
    And the times of listed project "_unassigned" are remembered
    And project "_unassigned" is fetched
    Then the API answers 200
    And the project reports the times remembered

  Scenario: The unassigned project is listed under its HTTP name
    Given a running API against an empty warehouse
    When project "acme" is created
    And project "Zeta" is created
    And network "baseline" is created in "_unassigned" on the "pypsa" framework
    And the projects are listed
    Then the API answers 200
    And the project listing reads "_unassigned", "acme", "Zeta"

  Scenario: A network on a framework this deployment lacks is still read
    Given a running API whose warehouse holds network "legacy" in project "acme" on framework "stub-fw"
    And framework "stub-fw" is not registered in this deployment
    When network "legacy" of "acme" is fetched
    Then the API answers 200
    And the body names framework "stub-fw"
