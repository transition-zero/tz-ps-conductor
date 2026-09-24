# OpenTelemetry scaffolding for the backend

Date: 2026-09-24

This change gives the backend OpenTelemetry tracer, meter and logger providers that export over OTLP to an endpoint named in the config document. It records no signal of its own. Later changes, starting with runner-stack logging and NetCDF-import logging, record spans, metrics and log records through the OpenTelemetry API, and those reach the collector with no further setup.

Telemetry is off unless the config document turns it on. An unconfigured service opens no connection and answers every request as it does now.

## Turning it on

A new `telemetry` section of the config document:

```json
{"telemetry": {"enabled": true, "endpoint": "http://collector:4318"}}
```

- `enabled` defaults to `false`. A section that names only an endpoint sends nothing.
- `endpoint` is the base URL of an OTLP/HTTP receiver. An exporter given an explicit endpoint uses it exactly as given, so the backend builds each signal's URL itself. It keeps the scheme, host, port and any path prefix, removes trailing slashes from the path, and appends `/v1/traces`, `/v1/metrics` or `/v1/logs`. So `http://collector:4318`, `http://collector:4318/` and `http://collector:4318/tenant/otlp/` give `http://collector:4318/v1/traces` and `http://collector:4318/tenant/otlp/v1/traces`. Plain concatenation would give `//v1/traces`, because pydantic adds a trailing slash to a URL with no path, and `urljoin` would drop the prefix.
- The section refuses `enabled` without an endpoint, an endpoint that is not an HTTP URL, an endpoint with a query string or a fragment, and any key it does not know. A refused section stops the service starting, with an error that names the problem.

Every signal carries `service.name = "tz-ps-composer"`, the name the durable runner already gives DBOS, and `service.version` from the installed `tz-ps-composer-backend` distribution.

## How it works

`backend/src/tz_ps_composer/telemetry.py` holds `TelemetryConfig`, `start_telemetry(config)` and `stop_telemetry()`.

```mermaid
sequenceDiagram
    participant L as HTTP lifespan
    participant T as telemetry
    participant G as OpenTelemetry globals
    participant D as dependencies
    L->>T: start_telemetry(config)
    Note over T: a refused section or a provider set by another component stops startup here
    Note over T: build every exporter, processor and reader, and shut them down on failure
    opt first enabled start in this process
        T->>G: set providers, attach one delegating processor per signal
    end
    T->>G: give each delegating processor a batch processor, add metric reader
    L->>D: get_warehouse(), get_runner()
    L->>D: clear_runner()
    L->>T: stop_telemetry(), in finally
    T->>G: flush, shut down batch processors, remove metric reader
```

- **Start runs first in the lifespan**, before `get_warehouse()`. A refused section stops startup before the warehouse opens or the runner recovers a job.
- **Start sets nothing until everything is built.** Building can fail: an exporter raises when built if `OTEL_EXPORTER_OTLP_TIMEOUT` is not a number, and each batch processor and the metric reader starts a thread when built. A global provider cannot be unset once set. So start first checks for a provider another component set, then builds every exporter, batch processor and the metric reader, and on the first start the providers and the delegating processors. If any step fails, it shuts down what it built and raises. Only then does it set the globals and attach, which cannot fail once the check has passed. A failed start sets no global and leaves no export thread.
- **Stop always runs once start has succeeded.** Everything after start sits in a `try`, and the `finally` stops telemetry in a worker thread, after `clear_runner()` on a normal shutdown. So a warehouse or runner that fails to start does not leave exporters running. The final flush does network I/O, and against an unreachable endpoint it can wait for the exporter timeout, 10 s by default. `clear_dependencies()` also calls it.
- **The providers are set once per process.** OpenTelemetry ignores a second `set_tracer_provider`, and the same holds for the meter and logger providers. So the first enabled start sets them and attaches one delegating span processor and one delegating log processor, which stay for the life of the process. Each start gives them a fresh batch processor and adds a metric reader. Each stop flushes and shuts those down and clears them. A service that starts, stops and starts again has one processor per signal and exports each signal exactly once. Attaching a new processor per start instead would leave every shut-down one attached, still running for every span.
- **A provider set by another component stops an enabled start.** If something else, such as `opentelemetry-instrument`, set a global provider first, OpenTelemetry would ignore the backend's. The backend's exporters would then sit on a provider nothing uses. So an enabled start refuses, naming the provider already set. With telemetry off, the backend leaves any existing provider alone.

Library use without the HTTP service, such as a notebook, gets no telemetry. Setup lives in the lifespan, not in `get_warehouse()` or `get_runner()`.

## DBOS

DBOS has its own optional OpenTelemetry support, switched on by `enable_otlp`. This change leaves it off, and adds no `dbos[otel]` dependency. With the flag unset, DBOS reads and writes no OpenTelemetry state, so it cannot replace the backend's providers.

Switching it on would make DBOS export a span for each workflow and step and the records of its own logger. Nothing in this change tests those, so they belong with runner-stack logging. The way to switch it on is already known: set the backend's providers first, then pass `enable_otlp=True` with empty endpoint lists. DBOS then reuses the providers already set and adds no exporter. Giving DBOS the same endpoint instead would export every span twice.

## Environment variables

`backend/CLAUDE.md` says individual environment variables never override the config document. This change keeps that for what the document names: the endpoint and the service name and version are passed explicitly, so no `OTEL_*` variable changes where telemetry goes or what it is called.

The SDK's tuning variables stay live. They cover timeouts, batching, the metric export interval, headers and `OTEL_SDK_DISABLED`. `OTEL_SDK_DISABLED=true` switches telemetry off even when the document enables it. Passing every tuning value explicitly would copy SDK defaults into this repository and add config fields nothing tests. `backend/CLAUDE.md` gains a sentence naming this exception.

## Dependencies

- Runtime: `opentelemetry-api`, `opentelemetry-sdk` and `opentelemetry-exporter-otlp-proto-http`, each `>=1.44,<1.45`. The cap is one minor series because the delegating log processor implements the SDK's `LogRecordProcessor`, and that interface changed within 1.x: `emit` became `on_emit` by 1.36, and its argument changed type by 1.39. A bump moves all of them together and reruns the tests. HTTP/protobuf rather than gRPC, because that is the exporter DBOS's `otel` extra pins, so switching DBOS on later adds no second exporter.
- Dev: `opentelemetry-proto` `>=1.44,<1.45`, to decode what the test receiver gets.

## Tests

The acceptance scenarios are in `backend/tests/features/telemetry_setup.feature`. They cover:

- telemetry off with no section, and off with a section that names an endpoint;
- a provider set by another component left alone when telemetry is off, and refused when it is on;
- a span, a metric and a log record reaching the endpoint after the durable runner has started, including under a path prefix and with a trailing slash;
- the service name and version on all three signals;
- export on stop, and exactly one export after a restart;
- a refused section stopping startup, a failed startup stopping telemetry, and a start that fails part-way leaving no provider set and no export thread;
- an unreachable endpoint that fails no request.

They run against a test OTLP receiver in `backend/tests/support/otlp_receiver.py`, an HTTP server that decodes each export request. Tests flush the providers rather than sleep.

The providers are set once per process, and a test worker runs many scenarios. The test process never resets them. Resetting OpenTelemetry's globals does not work: `ProxyTracer` caches the first real tracer it resolves, so a tracer taken at module level, the normal way to instrument code, stays bound to the old provider and later scenarios emit nothing. So the five scenarios that need a process where telemetry was never set up, or where another component set a provider, run in a child process, as the crash-recovery test does. The rest share one set of providers per test worker.

## Rejected alternatives

- **`OTEL_*` variables as the config.** This is what operators expect, but it breaks the rule that the document decides, and the SDK falls back to localhost with no endpoint and ignores unknown variables, so the backend would need its own checks anyway.
- **A new `tz_ps_telemetry` package.** It adds a layer for one caller. `tz_ps_composer` already controls build order.
- **Resetting OpenTelemetry's globals between tests,** with `opentelemetry-test-utils`. It leaves module-level tracers bound to the old provider, and the package offers no stability guarantees.
- **Running every telemetry-on scenario in a child process.** Each scenario pays for a new interpreter, and its steps hide the process boundary.
- **Adopting a provider another component set.** Its resource, not the backend's, would name the service, and its owner also exports.
- **A new batch processor attached at each start.** It needs no processor classes of its own, but the SDK cannot remove a span or log processor, so the shut-down ones pile up and each still runs for every span. The delegating processors are the cost of avoiding that: this repository implements the SDK's processor interfaces and must follow them across releases.
- **Making stop final for the process.** Every test scenario starts the service, so each would need its own process.
- **Automatic FastAPI request spans.** These need their own scenarios and a decision on how a trace id relates to the per-request correlation id.

## Left to later work

- **DBOS export, and a bridge from Python `logging` to OTLP**, with runner-stack logging and NetCDF-import logging.
- **HTTP request spans**, with the correlation-id decision.
- **A bound on stop time with an unreachable endpoint.** It needs a number, and the number depends on the stop grace period of whatever runs the container. `backend/Dockerfile` sets none. Each signal with data pending can hold a stop for the exporter timeout.
- **The SDK's own warnings go to plain stderr.** An export failure is logged under the `opentelemetry` logger, which `logging_config.py` does not configure.
- **What a signal may carry.** No signal carries data yet. The first change that records a real span or log record decides what fields it may carry, because the endpoint is a new place data leaves the process.
