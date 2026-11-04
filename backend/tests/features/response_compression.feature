# Bound to tests/steps/response_compression.py, component_listings.py, series_reads.py,
# run_submission.py and api_lifecycle.py, and run by tests/test_features.py.
#
# A body under 500 bytes is sent as it is, so the listed network holds 20 buses.

Feature: Compressing a response for a client that accepts gzip

  Scenario: A list of one type is sent gzip-encoded to a client that accepts gzip
    Given a running API against an empty warehouse
    And project "acme" holds network "baseline"
    When 20 buses are saved to "acme"/"baseline"
    And the "buses" of "acme"/"baseline" are listed by a client that accepts gzip
    Then the API answers 200
    And the response is served as application/json
    And the response is gzip-encoded
    And the response varies by Accept-Encoding
    And the component listing holds 20 components

  Scenario: An input series read is streamed gzip-encoded
    Given a running API against an empty warehouse
    And project "acme" holds the read network over 3 timesteps
    When every series of the read network is written
    And the series of the read network are read by a client that accepts gzip
    Then the API answers 200
    And the response is served as application/json
    And the response is gzip-encoded
    And the response varies by Accept-Encoding
    And the read holds every series as written
