Feature: Searching and sorting the project listing

  Scenario: A search matches part of a name in any case, and counts only the matches
    Given a running API against an empty versioned warehouse
    When project "Offshore wind" is created
    And project "wind 2030" is created
    And project "Solar" is created
    And the projects are listed with "search=WIND"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "Offshore wind", "wind 2030"
    And the listing reports 2 projects in total
    When the projects are listed with "search=%20wind%20&limit=1&offset=1"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "wind 2030"
    And the listing reports 2 projects in total

  Scenario: A search reads every character literally
    Given a running API against an empty versioned warehouse
    When project "a_b" is created
    And project "aXb" is created
    And the projects are listed with "search=_b"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "a_b"

  Scenario: A blank search lists every project
    Given a running API against an empty versioned warehouse
    When project "acme" is created
    And the projects are listed with "search=%20"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "_unassigned", "acme"

  Scenario: Names sort without regard to case, either way
    Given a running API against an empty versioned warehouse
    When project "Zeta" is created
    And project "alpha" is created
    And project "acme" is created
    And project "Acme" is created
    And the projects are listed with "sort=name"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "_unassigned", "Acme", "acme", "alpha", "Zeta"
    When the projects are listed with "sort=-name"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "Zeta", "alpha", "acme", "Acme", "_unassigned"

  Scenario: Projects sort by how many networks they hold, ties by name
    Given a running API against an empty versioned warehouse
    When project "two" is created
    And network "first" is created in "two" on the "pypsa" framework
    And network "second" is created in "two" on the "pypsa" framework
    And project "one" is created
    And network "only" is created in "one" on the "pypsa" framework
    And project "Beta" is created
    And project "alpha" is created
    And the projects are listed with "sort=-network_count"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "two", "one", "_unassigned", "alpha", "Beta"
    When the projects are listed with "sort=network_count"
    Then the API answers 200
    And the response is served as application/json
    And the project listing reads "_unassigned", "alpha", "Beta", "one", "two"

  Scenario: An unknown sort is refused
    Given a running API against an empty versioned warehouse
    When the projects are listed with "sort=size"
    Then the API answers 422
    And the response is served as application/problem+json
    And the problem is a "validation-failed"
