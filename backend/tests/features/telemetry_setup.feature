# Bound to tests/steps/telemetry_setup.py and run by tests/test_features.py.

Feature: OpenTelemetry scaffolding

  Scenario: An unconfigured service sends no telemetry
    Given no telemetry configuration
    And an OTLP receiver that the OpenTelemetry endpoint variable points at
    And the service has started
    When a span, a metric data point and a log record are recorded through the OpenTelemetry API
    Then the span reports that it is not recording
    And the service answers GET /api/component-types with 200
    And the receiver has received no telemetry after the service stops

  Scenario: Telemetry that is configured but switched off sends nothing
    Given telemetry configuration that names the endpoint of an OTLP receiver and switches telemetry off
    And the service has started
    When a span, a metric data point and a log record are recorded through the OpenTelemetry API
    Then the span reports that it is not recording
    And the receiver has received no telemetry after the service stops

  Scenario: The OpenTelemetry disable variable switches telemetry off even when the config enables it
    Given the OpenTelemetry SDK disable variable is set to "true"
    And telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started
    When a span, a metric data point and a log record are recorded through the OpenTelemetry API
    Then the span reports that it is not recording
    And the receiver has received no telemetry after the service stops

  Scenario: An unconfigured service leaves a provider set by another component alone
    Given another component has already set the global OpenTelemetry tracer provider
    And no telemetry configuration
    When the service starts
    Then the service answers GET /api/component-types with 200
    And the global tracer provider is still the one the other component set

  Scenario: A span reaches the configured endpoint after the durable runner has started
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, which builds the durable runner
    When a span named "telemetry-check" is ended through the OpenTelemetry API
    Then the receiver receives exactly one span named "telemetry-check" once pending telemetry is flushed
    And that span carries the service.name resource attribute "tz-ps-composer"

  Scenario: A metric reaches the configured endpoint
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, which builds the durable runner
    When a counter named "telemetry.check" is incremented by 1 through the OpenTelemetry metrics API
    Then the receiver receives a data point for counter "telemetry.check" with the value 1 once pending telemetry is flushed

  Scenario: A log record emitted through the OpenTelemetry logs API reaches the configured endpoint
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, which builds the durable runner
    When a log record with the body "telemetry-check" is emitted through the OpenTelemetry logs API
    Then the receiver receives exactly one log record with the body "telemetry-check" once pending telemetry is flushed

  Scenario: Exported telemetry names the service and its version
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, which builds the durable runner
    When a span, a metric data point and a log record are recorded through the OpenTelemetry API
    Then all three signals the receiver receives once pending telemetry is flushed carry the service.name resource attribute "tz-ps-composer"
    And all three carry a service.version resource attribute equal to the installed version of the tz-ps-composer-backend distribution

  Scenario: Telemetry recorded before the service stops is exported when it stops
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, which builds the durable runner
    And a span, a metric data point and a log record have been recorded through the OpenTelemetry API with no flush asked for
    When the service stops
    Then the receiver has received all three by the time the stop completes

  Scenario: A second start in the same process exports each span once
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the service has started, stopped and started again in this process
    When a span named "restart-check" is ended through the OpenTelemetry API
    Then the receiver receives exactly one span named "restart-check" once pending telemetry is flushed

  Scenario Outline: Signals reach the receiver under the endpoint's own path
    Given telemetry is enabled with the endpoint "<endpoint>" of an OTLP receiver
    And the service has started, which builds the durable runner
    When a span, a metric data point and a log record are recorded through the OpenTelemetry API
    Then the receiver receives them at "<prefix>/v1/traces", "<prefix>/v1/metrics" and "<prefix>/v1/logs" once pending telemetry is flushed

    Examples:
      | endpoint                          | prefix       |
      | http://localhost:<port>           |              |
      | http://localhost:<port>/          |              |
      | http://localhost:<port>/tenant/otlp  | /tenant/otlp |
      | http://localhost:<port>/tenant/otlp/ | /tenant/otlp |

  Scenario Outline: Invalid telemetry configuration stops the service starting
    Given telemetry configuration that <fault>
    When the service starts
    Then the service does not start
    And the startup error names <named>

    Examples:
      | fault                                                  | named                              |
      | enables telemetry and gives no endpoint                | the missing endpoint               |
      | gives the endpoint "not a url"                         | the endpoint value "not a url"     |
      | holds a telemetry setting the backend does not know, "endpiont" | the setting "endpiont"    |
      | gives the endpoint "http://localhost:4318/?tenant=a"   | the query string in the endpoint   |
      | gives the endpoint "http://localhost:4318/#otlp"        | the fragment in the endpoint       |
      | gives the endpoint "http://user:secret@localhost:4318"  | the credentials in the endpoint    | # trufflehog:ignore

  Scenario: An unreachable endpoint does not stop the service or fail a request
    Given telemetry is enabled with an OTLP endpoint on localhost where nothing listens
    And the service has started, which builds the durable runner
    And a span has been ended through the OpenTelemetry API
    When a client requests GET /api/component-types
    Then the service answers 200
    And the response body is the same as an unconfigured service answers

  Scenario Outline: A provider set by another component stops an enabled service starting
    Given another component has already set the global OpenTelemetry <signal> provider
    And telemetry is enabled with the endpoint of an OTLP receiver
    When the service starts
    Then the service does not start
    And the startup error names the <signal> provider that is already set

    Examples:
      | signal |
      | tracer |
      | meter  |
      | logger |

  Scenario: A startup that fails after telemetry has started stops telemetry
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And a storage root that cannot be opened
    When the service starts
    Then the service does not start
    And a span named "after-failed-start" ended through the OpenTelemetry API afterwards is not received once pending telemetry is flushed

  Scenario: A start that fails part-way leaves nothing set up
    Given telemetry is enabled with the endpoint of an OTLP receiver
    And the OpenTelemetry exporter timeout variable is set to "not-a-number"
    When the service starts
    Then the service does not start
    And the global tracer, meter and logger providers are still the OpenTelemetry API's proxy providers
    And no OpenTelemetry export thread is running
