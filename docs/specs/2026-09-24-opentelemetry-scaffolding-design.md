# OpenTelemetry scaffolding for the backend

Date: 2026-09-24

## Summary

This change configures OpenTelemetry tracer, meter, and logger providers for the backend. When enabled, they export over OTLP/HTTP to an endpoint specified in the config document.

The scaffolding does not produce telemetry itself. Later changes, beginning with runner-stack and NetCDF-import logging, can record spans, metrics, and log records through the OpenTelemetry API without any further provider setup.

Telemetry is disabled by default. When it is not enabled, the service opens no telemetry connections and handles requests as it does today.

## Configuration

The config document gains a `telemetry` section:

```json
{"telemetry": {"enabled": true, "endpoint": "http://collector:4318"}}
```

- `enabled` defaults to `false`. Supplying an endpoint alone does not enable telemetry.
- `endpoint` is the base URL of an OTLP/HTTP receiver. The service refuses to start if telemetry is enabled without an endpoint, the endpoint is not an HTTP URL, the endpoint has a query string, a fragment, or a user name or password, or the section contains an unknown key. The startup error identifies the invalid setting. It never repeats a password, a query string or a fragment, because each can carry a secret. Credentials for a collector go in `OTEL_EXPORTER_OTLP_HEADERS`.

### Signal URLs

An exporter given an explicit endpoint uses it unchanged, so the backend builds each signal's URL itself:

1. Keep the endpoint's scheme, host, port, and path.
2. Remove trailing slashes from the path.
3. Append `/v1/traces`, `/v1/metrics`, or `/v1/logs`.

| Endpoint | Trace URL |
|---|---|
| `http://collector:4318` | `http://collector:4318/v1/traces` |
| `http://collector:4318/` | `http://collector:4318/v1/traces` |
| `http://collector:4318/tenant/otlp/` | `http://collector:4318/tenant/otlp/v1/traces` |

Plain concatenation would produce `//v1/traces`, because pydantic adds a trailing slash to a URL with no path. `urljoin` would drop a path prefix such as `/tenant/otlp`.

### Resource attributes

Every exported signal includes these resource attributes:

- `service.name = "tz-ps-composer"`, matching the application name already supplied to DBOS;
- `service.version`, read from the installed `tz-ps-composer-backend` distribution.

## Lifecycle

`backend/src/tz_ps_composer/telemetry.py` defines `TelemetryConfig`, `start_telemetry(config)`, and `stop_telemetry()`.

```mermaid
sequenceDiagram
    participant L as HTTP lifespan
    participant T as telemetry
    participant G as OpenTelemetry globals
    participant D as dependencies
    L->>T: start_telemetry(config)
    Note over T: Invalid config stops startup
    Note over T: A provider owned by another component stops startup
    Note over T: Build every exporter, processor, and reader, and shut them down if one fails
    opt First enabled start in this process
        T->>G: Set providers, attach delegating processors, and build the one metric reader
    end
    T->>G: Give the delegates fresh batch processors and a fresh metric exporter
    L->>D: get_warehouse(), get_runner()
    L->>T: log_telemetry_state(config)
    L->>D: stop_runner(), stop_warehouse()
    L->>T: stop_telemetry(), also after a failed startup
    T->>G: Flush and shut down batch processors and the metric exporter, and clear the delegates
```

### Startup

Telemetry starts before `get_warehouse()`. Invalid telemetry configuration therefore stops startup before the warehouse opens or the runner recovers a job.

OpenTelemetry providers can be set only once per process. On the first enabled start, the backend installs its tracer, meter, and logger providers. It also attaches one delegating span processor and one delegating log processor, and builds one metric reader that reports through a delegating metric exporter. All three remain for the lifetime of the process.

Each enabled start supplies fresh batch processors and a fresh metric exporter to the delegates. The metric reader is not added and removed per start, because `MeterProvider.force_flush` flushes only the readers passed to its constructor: a reader added later would never be flushed. This supports a start-stop-start lifecycle without accumulating processors or exporting a signal more than once. A second start before a stop with the same settings changes nothing, and one with different settings raises.

### Atomic start

Building the export components can fail. An exporter raises when it is built if `OTEL_EXPORTER_OTLP_TIMEOUT` is not a number, and each batch processor and the metric reader starts a thread when it is built. A global provider cannot be unset once it is set.

Start therefore sets nothing until everything is built:

1. Check that no other component has installed a global provider.
2. Build every exporter and batch processor, and on the first start the providers, the delegates and the metric reader.
3. If any step fails, shut down what was built and raise.
4. Set the global providers and hand the batch processors to the delegates. These steps cannot fail once the first check has passed.

A start that fails sets no global provider and leaves no export thread running.

### Provider ownership

An enabled start refuses to proceed if another component, such as `opentelemetry-instrument`, has already installed any global provider. OpenTelemetry would ignore the backend's attempt to replace that provider, leaving the backend's exporters attached to a provider that no instrumentation uses.

The error identifies the provider that is already installed. When telemetry is disabled, the backend leaves existing providers untouched.

### Shutdown

Everything after startup runs inside a `try` block, and `stop_telemetry()` runs in a worker thread whether startup succeeds or fails. Telemetry therefore stops even if the warehouse or runner fails to start. If stopping telemetry also fails after a failed startup, the stop error is logged and the startup error is the one raised.

On a normal shutdown, the runner is cleared before telemetry stops, so that telemetry produced during runner shutdown can still be exported. Stopping telemetry flushes and shuts down the current batch processors, flushes the metric reader and shuts down its exporter, and clears the delegates. Each signal stops even if an earlier one fails, and telemetry is marked stopped either way, so a later start works. `clear_dependencies()` also stops telemetry, even if stopping the runner fails.

The final flush performs network I/O. With an unreachable endpoint, it may wait for the exporter's timeout, which defaults to 10 seconds.

Once the warehouse is open, and logging with it, the lifespan logs one INFO line saying whether telemetry is on: `telemetry is off`, `telemetry exports to <endpoint>`, or `telemetry is off: OTEL_SDK_DISABLED is set`.

Library use outside the HTTP service, including notebooks, does not configure telemetry. Setup belongs to the HTTP lifespan rather than `get_warehouse()` or `get_runner()`.

## DBOS

DBOS provides optional OpenTelemetry support through `enable_otlp`. This change leaves it disabled and does not add the `dbos[otel]` dependency. With the flag unset, DBOS does not read or modify OpenTelemetry state and cannot replace the backend's providers.

Enabling DBOS telemetry belongs to the later runner-stack logging change, which will test its workflow spans, step spans, and log records. The intended setup is:

1. Install the backend's providers.
2. Pass `enable_otlp=True` to DBOS with empty endpoint lists.

DBOS then uses the existing providers without adding exporters. Passing the same endpoint to DBOS would instead add a second exporter to the shared tracer provider, and every span would be exported twice.

## Environment variables

`backend/CLAUDE.md` states that individual environment variables do not override the config document. This remains true for values owned by the document: the backend passes the endpoint, service name, and service version explicitly.

OpenTelemetry SDK tuning variables remain active. They control exporter timeouts, batching, metric export intervals, headers, and `OTEL_SDK_DISABLED`. In particular, `OTEL_SDK_DISABLED=true` disables telemetry even when the config document enables it. The metric temporality and aggregation variables, such as `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`, also apply: the one metric reader is built once and reports through a delegating exporter, so that exporter takes its temporality and aggregation from the first start's OTLP exporter.

Passing every tuning value explicitly would duplicate SDK defaults and introduce untested config fields. `backend/CLAUDE.md` therefore documents SDK tuning variables as an explicit exception to the general environment-variable rule.

## Dependencies

Runtime dependencies:

- `opentelemetry-api>=1.44,<1.45`
- `opentelemetry-sdk>=1.44,<1.45`
- `opentelemetry-exporter-otlp-proto-http>=1.44,<1.45`

The range is one minor series because the delegating log processor implements the SDK's `LogRecordProcessor`, and that interface has changed within 1.x: `emit` became `on_emit` by 1.36, and its argument changed type by 1.39. A version bump moves all the OpenTelemetry packages together and reruns the tests.

The backend uses HTTP/protobuf rather than gRPC because DBOS's `otel` extra pins the same exporter. Enabling DBOS telemetry later therefore does not introduce a second exporter implementation.

The development dependency `opentelemetry-proto>=1.44,<1.45` is used to decode requests received by the test OTLP server.

## Tests

Acceptance scenarios live in `backend/tests/features/telemetry_setup.feature`. They check that:

- telemetry remains off when the section is absent or switches telemetry off;
- a provider installed by another component is left untouched when telemetry is off and causes startup to fail when telemetry is on;
- a span, metric, and log record reach the receiver after the durable runner starts;
- signals reach the receiver under the endpoint's path prefix, with or without a trailing slash;
- all three signals carry the expected service name and version;
- stopping the service exports pending telemetry;
- restarting the service exports each span exactly once;
- invalid configuration, including a query string, fragment or credentials in the endpoint, prevents startup;
- a second start with different settings is refused;
- `OTEL_SDK_DISABLED=true` switches telemetry off even when the config enables it;
- a metric temporality preference in the environment is honoured;
- a stop that fails part-way still stops every signal, and never hides a startup error;
- the service logs whether telemetry is on;
- a start that fails part-way leaves no provider set and no export thread running;
- a later startup failure still stops telemetry; and
- an unreachable endpoint does not fail an application request.

The scenarios use a test OTLP receiver in `backend/tests/support/otlp_receiver.py`. It runs an HTTP server, accepts any path ending in `/v1/traces`, `/v1/metrics`, or `/v1/logs`, and decodes each export request. Tests explicitly flush providers instead of sleeping.

### Process isolation

OpenTelemetry providers are process-global and can be installed only once. Tests must not reset them between scenarios: `ProxyTracer` caches the first concrete tracer it resolves, so a module-level tracer would remain bound to the old provider and later scenarios would emit nothing.

The scenarios that require a process with no backend provider, or where the SDK must read an environment variable when its providers are built, or with a provider installed by another component, run in child processes, following the existing crash-recovery test. All remaining scenarios share one backend-owned provider set per test worker.

## Rejected alternatives

- **Use `OTEL_*` variables as the primary configuration.** Operators may expect this convention, but it conflicts with the rule that the config document is authoritative. The SDK also defaults to localhost when no endpoint is supplied and ignores unknown variables, so the backend would still need its own validation.
- **Create a `tz_ps_telemetry` package.** Telemetry currently has one caller, and `tz_ps_composer` already owns composition and startup order.
- **Reset OpenTelemetry globals between tests.** Resetting them leaves module-level instrumentation handles bound to the old providers. The proposed `opentelemetry-test-utils` package also provides no stability guarantees for use outside OpenTelemetry's own test suite.
- **Run every telemetry-enabled scenario in a child process.** This isolates global state, but every scenario pays for a new interpreter and its steps obscure the process boundary.
- **Adopt providers installed by another component.** Those providers carry the other component's resource attributes and may already export independently.
- **Attach new batch processors on every start.** The SDK cannot remove span or log processors. Shut-down processors would therefore accumulate and continue receiving every signal. The delegating processors avoid this at a cost: this repository implements the SDK's processor interfaces and must follow them across releases.
- **Make shutdown final for the process.** Every test scenario starts and stops the service, so this would require a separate process for each scenario.
- **Allow any 1.x release of the OpenTelemetry packages.** The lock file freezes the installed version, but the declared range would claim compatibility with minor releases that have changed the log processor interface.
- **Add automatic FastAPI request spans.** These require separate acceptance scenarios and a decision about how OpenTelemetry trace IDs relate to the existing per-request correlation ID.

## Deferred work

- Enable DBOS export and bridge Python `logging` to OTLP as part of runner-stack and NetCDF-import logging.
- Add HTTP request spans after deciding how trace IDs and correlation IDs relate.
- Bound shutdown time for an unreachable endpoint. The appropriate limit depends on the container runtime's shutdown grace period, and the root `Dockerfile` does not set one. Each signal with pending data may wait for its exporter timeout.
- Decide how to route OpenTelemetry SDK warnings. Export failures currently go to the `opentelemetry` logger, which `logging_config.py` does not configure, and therefore appear on plain stderr.
- Define what application data telemetry may contain. The first change that emits a real span or log record must establish this policy, because telemetry introduces a new path by which data leaves the process.
