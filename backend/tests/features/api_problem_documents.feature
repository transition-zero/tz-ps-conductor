# Bound to tests/steps/api_problem_documents.py and run by tests/test_features.py.
#
# RFC 9457: `type` is the identifier a client matches on and is a relative reference
# `/problems/<slug>`; `title` is prose. The body's `status` repeats the HTTP status so
# that software reading only one of the two still behaves correctly.

Feature: Every API error is an RFC 9457 problem document

  Scenario Outline: <case> is reported as <status> <slug>
    Given an API to send failing requests to
    When the request that provokes <case> is sent
    Then the failure is <status>
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/<slug>"
    And the failure status in the body is <status>
    And the failure instance is a urn:uuid

    Examples:
      | case                                    | status | slug                   |
      | an unknown project                      | 404    | project-not-found      |
      | an unknown network                      | 404    | network-not-found      |
      | an unknown run                          | 404    | run-not-found          |
      | the log of an unknown run               | 404    | run-not-found          |
      | a framework this deployment lacks       | 422    | unknown-framework      |
      | a component type nothing declares       | 404    | component-type-not-found |
      | a body naming a different type          | 422    | component-type-mismatch |
      | an attribute nothing declares           | 422    | invalid-component-attributes |
      | an attribute of the wrong type          | 422    | invalid-component-attributes |
      | a component missing a required attribute | 422   | invalid-component-attributes |
      | a curve the framework cannot build       | 422    | invalid-network-values |
      | a component already in the network      | 409    | component-exists       |
      | a write with a stale If-Match           | 412    | precondition-failed    |
      | a network name already in the project   | 409    | network-exists         |
      | a project name already in the warehouse | 409    | project-exists         |
      | results asked for before the run ends   | 409    | run-unfinished         |
      | results that cannot be read             | 409    | results-expired        |
      | results of a run that writes a handover | 409    | result-not-stored      |
      | an objective no number can hold         | 409    | objective-unreportable |
      | a body that does not parse              | 422    | validation-failed      |
      | a project name of only spaces           | 422    | validation-failed      |
      | a project name padded with a space      | 422    | validation-failed      |
      | a network name holding a slash          | 422    | validation-failed      |
      | a framework name of only spaces         | 422    | validation-failed      |
      | a path with no route                    | 404    | not-found              |
      | a method the path does not serve        | 405    | method-not-allowed     |

  # The record lock is the JSON adapter's, and a versioned warehouse opens no lock file,
  # so this case names the unversioned one.
  Scenario: storage that refuses its lock file is reported as 503 storage-unavailable
    Given an API whose warehouse is unversioned
    When the request that provokes storage that refuses its lock file is sent
    Then the failure is 503
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/storage-unavailable"
    And the failure status in the body is 503
    And the failure instance is a urn:uuid

  # The git adapter is a second implementation behind the same routes, and its create
  # path answers from a ref guard rather than from an exists check. A duplicate has to
  # read the same on both backends, or the problem vocabulary depends on a deployment
  # setting the client cannot see.
  Scenario Outline: <case> is <status> <slug> on a versioned warehouse
    Given an API whose warehouse is versioned
    When the request that provokes <case> is sent
    Then the failure is <status>
    And the failure is served as application/problem+json
    And the failure type reads "/problems/<slug>"
    And the failure status in the body is <status>

    Examples:
      | case                                    | status | slug            |
      | a network name already in the project   | 409    | network-exists  |
      | a project name already in the warehouse | 409    | project-exists  |

  # Each backend moves a project's records differently, so each refusal runs on both.
  Scenario Outline: A rename refused for <case> is <status> <slug> on a <backend> warehouse
    Given an API whose warehouse is <backend>
    When the request that provokes <case> is sent
    Then the failure is <status>
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/<slug>"
    And the failure status in the body is <status>
    And the failure instance is a urn:uuid

    Examples:
      | case                                  | backend     | status | slug              |
      | a rename to a name already taken      | versioned   | 409    | project-exists    |
      | a rename to a name already taken      | unversioned | 409    | project-exists    |
      | a rename of the unassigned project    | versioned   | 409    | reserved-project  |
      | a rename of the unassigned project    | unversioned | 409    | reserved-project  |
      | a rename of a project that is absent  | versioned   | 404    | project-not-found |
      | a rename of a project that is absent  | unversioned | 404    | project-not-found |
      | a rename to _unassigned               | versioned   | 422    | validation-failed |
      | a rename to _unassigned               | unversioned | 422    | validation-failed |
      | a project change holding only a null  | versioned   | 422    | validation-failed |
      | a project change holding only a null  | unversioned | 422    | validation-failed |

  # PostgreSQL cannot store the NUL character, so no backend stores it.
  Scenario Outline: <case> is refused as 422 validation-failed at <location>
    Given an API to send failing requests to
    When the request that provokes <case> is sent
    Then the failure is 422
    And the failure type reads "/problems/validation-failed"
    And the failure lists "<location>" as the field that failed

    Examples:
      | case                                      | location          |
      | a project description holding NUL         | body.description  |
      | a project change holding NUL              | body.description  |
      | a network description holding NUL         | body.description  |
      | a network description change holding NUL  | body.description  |
      | a timestep label holding NUL              | body.timesteps.1  |
      | a replaced timestep label holding NUL     | body.timesteps.1  |
      | a component name holding NUL              | body.name         |
      | a batch title holding NUL                 | body.title        |
      | a batch description holding NUL           | body.description  |
      | a restore title holding NUL               | body.title        |
      | a restore description holding NUL         | body.description  |
      | a copy title holding NUL                  | body.title        |
      | a copy description holding NUL            | body.description  |
      | a series write description holding NUL    | query.description |
      | an import title holding NUL               | query.title       |
      | an import description holding NUL         | query.description |

  Scenario: A component attribute value holding NUL is refused as 422 invalid-component-attributes
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with the attributes {"carrier": "gas\u0000"} is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.carrier" as the field that failed
    And the network still has its earlier number of versions

  # An unversioned warehouse keeps one version, so the only refusal it can give is the
  # last version.
  Scenario Outline: A version delete refused for <case> is <status> <slug> on a <backend> warehouse
    Given an API whose warehouse is <backend>
    When the request that provokes <case> is sent
    Then the failure is <status>
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/<slug>"
    And the failure status in the body is <status>
    And the failure instance is a urn:uuid

    Examples:
      | case                                  | backend     | status | slug                         |
      | a delete of the only version          | versioned   | 409    | last-version                 |
      | a delete of the only version          | unversioned | 409    | last-version                 |
      | a delete of the current version       | versioned   | 409    | current-version              |
      | a delete of a version others derive from | versioned  | 409  | version-has-derived-versions |

  # The warehouse's message tells a Python caller to call update(), which a client over
  # HTTP has no equivalent of.
  Scenario: The current-version refusal names no Python call
    Given an API whose warehouse is versioned
    When the request that provokes a delete of the current version is sent
    Then the failure is 409
    And the failure detail does not mention "update()"

  # An HTTP client cannot call Framework.register_unsupported.
  Scenario: The HTTP refusal of an unknown framework does not name the Python opt-in
    Given an API to send failing requests to
    When a network on framework "my-pypsa" is created
    Then the failure is 422
    And the failure type reads "/problems/unknown-framework"
    And the failure detail does not mention "register_unsupported"

  Scenario: The HTTP read of a stored network with an undeclared part answers 200
    Given a running API against a warehouse holding a PyPSA network whose stored document holds component "dc" of type "DataCentre"
    When the components of the network holding the undeclared part are read
    Then the read of the stored network answers 200

  # These three are the responses FastAPI writes itself, which were plain
  # application/json with a bare detail before this feature existed.
  Scenario: A body that fails validation reports each field separately
    Given an API to send failing requests to
    When the request that provokes a body that does not parse is sent
    Then the failure lists the field that failed

  # A component attribute is validated by the framework at runtime, not by the request
  # schema, so it reports through a different path. One shape reaches the client either
  # way.
  Scenario: A component attribute the framework refuses is reported field by field
    Given an API to send failing requests to
    When the request that provokes an attribute of the wrong type is sent
    Then the failure lists "body.p_nom" as the field that failed

  # A multi-port component refuses through a validator of its own rather than through
  # pydantic's extra check, and one entry per attribute is what lets a client fix them
  # in one round trip rather than one each.
  Scenario: Two attributes a multi-port component refuses are reported one each
    Given an API to send failing requests to
    When the request that provokes two undeclared port attributes is sent
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.bus02", "body.nonsense" as the fields that failed

  # A curve in a component body is written after the component is added, so a curve the
  # framework cannot hold must still be reported against the field that carried it, and
  # must store nothing.
  Scenario Outline: <case> in an HTTP component body is refused as 422 invalid-component-attributes
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with <attribute> of <value> is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.<attribute>" as the field that failed
    And the network still has its earlier number of versions

    Examples:
      | case                                    | attribute    | value                              |
      | a curve on an attribute that takes none | p_max_pu     | {"0": 0.0, "1": 1.0}               |
      | a breakpoint written twice              | capital_cost | {"0": 0.0, "0.0": 9.0, "500": 4.0} |
      | a breakpoint that is not a number       | capital_cost | {"zero": 0.0}                      |

  # The value is refused when the component is built and the curve when it is written, so
  # the route has to collect both or a client fixes the body one refusal at a time.
  Scenario: A body with a bad value and a bad curve reports both
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with the attributes {"p_nom": "abc", "capital_cost": {"0": "x", "1": 1.0}} is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.p_nom", "body.capital_cost" as the fields that failed
    And the network still has its earlier number of versions

  # A curve is checked on a component the route builds from the accepted values. When the
  # refused value is one the component needs, none can be built, so only it is reported.
  Scenario: A body whose required attribute is refused reports that attribute alone
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with the attributes {"bus": null, "capital_cost": {"0": "x", "1": 1.0}} is posted
    Then the failure is 422
    And the failure lists "body.bus" as the field that failed
    And the network still has its earlier number of versions

  # A reference that resolves late is legal in the Python API, so the check runs at the
  # save. A client therefore adds a bus before the components on it.
  Scenario: A reference to a component that does not exist is refused
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "wind" on bus "ghost" is created
    Then the failure is 422
    And the failure is served as application/problem+json
    And the failure type reads "/problems/invalid-network-values"
    And the failure lists "Generator.wind.bus" as the field that failed
    And the failure message for "Generator.wind.bus" names "ghost"
    And the failure detail gives 1 problem
    And the network still has its earlier number of versions

  # The response's detail gives only the count, so the log is where an operator reads
  # which value failed.
  Scenario: The server log names each problem of an invalid network
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    And the server log is captured at INFO
    When a generator "wind" on bus "ghost" is created
    Then the failure is 422
    And the server log names "ghost"

  Scenario: An absent network makes one record above DEBUG
    Given an API to send failing requests to
    And a stored project holding no network
    And the server log is captured at DEBUG
    When a network that is not stored is read
    Then the failure is 404
    And the server log holds one record above DEBUG, an INFO from "tz_ps_http.app"
    And the server log holds a DEBUG record from "tz_ps_datawarehouse"

  Scenario: Each record a request makes names the request
    Given the server log is written to a file at DEBUG
    And an API to send failing requests to
    When the request that provokes an unknown project is sent
    Then the failure is 404
    And the server log file holds an INFO from "tz_ps_http.app" naming the failure's request
    And the server log file holds a DEBUG from "tz_ps_datawarehouse" naming the failure's request
    And no server log line holds "urn:uuid:"

  # The unmapped failure is answered outside the middleware that names the request.
  Scenario: An unmapped failure's record names the request
    Given the server log is written to a file at DEBUG
    And an API whose warehouse raises an error nobody mapped
    When the request that provokes an unmapped failure is sent
    Then the failure is 500
    And the server log file holds an ERROR from "tz_ps_http.app" naming the failure's request
    And no server log line holds "urn:uuid:"

  # uvicorn logs the exception the app re-raises, which the app has already logged.
  Scenario: An unmapped failure under uvicorn is logged once
    Given the server log is written to a file at DEBUG
    And an API served by uvicorn whose warehouse raises an error nobody mapped
    When the request that provokes an unmapped failure is sent to uvicorn, which then stops
    Then the failure is 500
    And the only ERROR in the server log file is from "tz_ps_http.app" and names the failure's request
    And the server log file holds an INFO from "uvicorn.error"

  Scenario: Every problem of one HTTP body is listed
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a link "l" on buses "ghost0" and "ghost1" is created
    Then the failure is 422
    And the failure lists "Link.l.bus0", "Link.l.bus1" in that order
    And the failure detail gives 2 problems

  Scenario: A curve the framework cannot solve is located
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with a p_nom of 100 and a marginal_cost curve of {"0": 0.0, "0.5": 50.0} is created
    Then the failure is 422
    And the failure type reads "/problems/invalid-network-values"
    And the failure lists "Generator.gas.marginal_cost" as the field that failed
    And the network still has its earlier number of versions

  Scenario Outline: A create with <case> in a numeric attribute is refused
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with the raw attributes {"<attribute>": <value>} is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.<attribute>" as the field that failed
    And the failure detail reads "invalid attributes for Generator 'gas': <attribute> - <reason>"
    And the network still has its earlier number of versions

    Examples:
      | case                 | attribute     | value                | reason                                                          |
      | a boolean            | marginal_cost | true                 | a boolean is not a number                                       |
      | a boolean            | p_nom         | false                | a boolean is not a number                                       |
      | NaN                  | p_nom         | NaN                  | a number is finite; NaN and the infinities are sent as strings |
      | Infinity             | p_nom         | Infinity             | a number is finite; NaN and the infinities are sent as strings |
      | -Infinity            | marginal_cost | -Infinity            | a number is finite; NaN and the infinities are sent as strings |
      | a boolean in a curve | capital_cost  | {"0": true, "1": 2.0} | breakpoint 0: a boolean is not a number                         |

  # efficiency2 is a member of the efficiency family, so it is numeric as efficiency is.
  # Without the refusal, the model's lax float would store true as 1.0.
  Scenario: A boolean on a numbered port attribute is refused as on its base
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "efficiency2": true} is sent to "links" of "acme"/"baseline"
    Then the API answers 422
    And the problem is a "invalid-component-attributes"
    And the refusal locates "body.efficiency2"

  # The model's refusals come first, in the order it reports them, then the numbers refused
  # before it, in the body's order: capital_cost sorts before both and is still last.
  Scenario: A create reports a refused number together with the model's refusals
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When the generator body {"component_type": "Generator", "name": "gas", "foo": 1, "capital_cost": true} is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.bus", "body.foo", "body.capital_cost" in that order
    And the failure detail reads "invalid attributes for Generator 'gas': bus - Field required, foo - Extra inputs are not permitted, capital_cost - a boolean is not a number"
    And the network still has its earlier number of versions

  Scenario: A curve the model refuses for another reason keeps one entry for a boolean in it
    Given an API to send failing requests to
    And a stored network holding bus "zone_1"
    When a generator "gas" on bus "zone_1" with the raw attributes {"capital_cost": {"0": true, "0.0": 1.0}} is posted
    Then the failure is 422
    And the failure type reads "/problems/invalid-component-attributes"
    And the failure lists "body.capital_cost" as the field that failed
    And the failure detail reads "invalid attributes for Generator 'gas': capital_cost - 'capital_cost' is a curve whose x coordinate 0.0 is written twice, as '0' and '0.0'."
    And the network still has its earlier number of versions

  # `unmapped` holds what a framework declares nothing about, and an import fills it.
  # A client that could send it would store unvalidated data under a name nothing
  # declares - the same thing the 422 for an undeclared attribute refuses, reached by
  # nesting it one level down.
  Scenario: A body naming the import-only field is refused
    Given an API to send failing requests to
    When the request that provokes a body naming the import-only field is sent
    Then the failure is 422
    And the failure lists "body.unmapped" as the field that failed

  # Two requests read one network and both write it. The second must be refused rather
  # than overwrite the first, and told so - not told the version it read is missing.
  Scenario: A write against a superseded version is 409 version-conflict
    Given an API whose warehouse reports every write as superseded
    When the request that provokes a component write is sent
    Then the failure is 409
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/version-conflict"
    And the failure status in the body is 409
    And the failure instance is a urn:uuid

  Scenario: An error the app does not map says nothing about itself
    Given an API whose warehouse raises an error nobody mapped
    When the request that provokes an unmapped failure is sent
    Then the failure is 500
    And the failure type reads "/problems/internal-error"
    And the failure detail names no exception

  # A version that exists but holds no results is a refusal, not a miss, so it is 409
  # rather than 404. "parent_version_id" is a composer kwarg with no equivalent on this
  # route's query string, so no advice naming it may reach the wire.
  Scenario: An explicit version that was saved, not solved, is 409 network-not-solved
    Given an API to send failing requests to
    When the request that provokes a version that was saved, not solved is sent
    Then the failure is 409
    And the failure is served as application/problem+json
    And the failure carries a type, title, status and detail
    And the failure type reads "/problems/network-not-solved"
    And the failure status in the body is 409
    And the failure instance is a urn:uuid
    And the failure detail does not mention "parent_version_id"
