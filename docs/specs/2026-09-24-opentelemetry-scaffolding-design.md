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
- `endpoint` is the base URL of an OTLP/HTTP receiver. The backend appends `/v1/traces`, `/v1/metrics` and `/v1/logs`, because an exporter given an explicit endpoint uses it exactly as given.
- The section refuses `enabled` without an endpoint, an endpoint that is not an HTTP URL, and any key it does not know. A refused section stops the service starting, with an error that names the problem.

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
    Note over T: a refused section stops startup here
    opt first enabled start in this process
        T->>G: set tracer, meter and logger providers
    end
    T->>G: attach span processor, log processor, metric reader
    L->>D: get_warehouse(), get_runner()
    L->>D: clear_runner()
    L->>T: stop_telemetry()
    T->>G: flush, shut down processors, remove metric reader
```

- **Start runs first in the lifespan**, before `get_warehouse()`. A refused section stops startup before the warehouse opens or the runner recovers a job.
- **Stop runs last**, after `clear_runner()`, in a worker thread. The final flush does network I/O, and against an unreachable endpoint it can wait for the exporter timeout, 10 s by default. `clear_dependencies()` also calls it.
- **The providers are set once per process.** OpenTelemetry ignores a second `set_tracer_provider`, and the same holds for the meter and logger providers. So the first enabled start sets them, and each start attaches a new span processor, log processor and metric reader. Each stop flushes and shuts those down. A shut-down processor stays attached and drops what it receives, so a service that starts, stops and starts again exports each signal exactly once.

Library use without the HTTP service, such as a notebook, gets no telemetry. Setup lives in the lifespan, not in `get_warehouse()` or `get_runner()`.

## DBOS

DBOS has its own optional OpenTelemetry support, switched on by `enable_otlp`. This change leaves it off, and adds no `dbos[otel]` dependency. With the flag unset, DBOS reads and writes no OpenTelemetry state, so it cannot replace the backend's providers.

Switching it on would make DBOS export a span for each workflow and step and the records of its own logger. Nothing in this change tests those, so they belong with runner-stack logging. The way to switch it on is already known: set the backend's providers first, then pass `enable_otlp=True` with empty endpoint lists. DBOS then reuses the providers already set and adds no exporter. Giving DBOS the same endpoint instead would export every span twice.

## Environment variables

`backend/CLAUDE.md` says individual environment variables never override the config document. This change keeps that for what the document names: the endpoint and the service name and version are passed explicitly, so no `OTEL_*` variable changes where telemetry goes or what it is called.

The SDK's tuning variables stay live. They cover timeouts, batching, the metric export interval, headers and `OTEL_SDK_DISABLED`. `OTEL_SDK_DISABLED=true` switches telemetry off even when the document enables it. Passing every tuning value explicitly would copy SDK defaults into this repository and add config fields nothing tests. `backend/CLAUDE.md` gains a sentence naming this exception.

## Dependencies

- Runtime: `opentelemetry-api`, `opentelemetry-sdk` and `opentelemetry-exporter-otlp-proto-http`, each `>=1.44,<2`. HTTP/protobuf rather than gRPC, because that is the exporter DBOS's `otel` extra pins, so switching DBOS on later adds no second exporter.
- Dev: `opentelemetry-proto`, to decode what the test receiver gets, and `opentelemetry-test-utils`. The latter pins `opentelemetry-sdk` to one exact version, so SDK bumps must move with it.

## Tests

The acceptance scenarios are in `backend/tests/features/telemetry_setup.feature`. They cover:

- telemetry off with no section, and off with a section that names an endpoint;
- a span, a metric and a log record reaching the endpoint after the durable runner has started;
- the service name and version on all three signals;
- export on stop, and exactly one export after a restart;
- a refused section stopping startup;
- an unreachable endpoint that fails no request.

They run against a test OTLP receiver in `backend/tests/support/otlp_receiver.py`, an HTTP server that decodes each export request. Tests flush the providers rather than sleep.

The providers are set once per process, and a test worker runs many scenarios. So an autouse fixture calls a test-only `clear_telemetry()` and OpenTelemetry's own reset helpers from `opentelemetry-test-utils`, as `clear_logging_handlers()` does for logging. Without it, a telemetry-off scenario that follows a telemetry-on one on the same worker would see recording spans, and would fail depending on test order.

## Rejected alternatives

- **`OTEL_*` variables as the config.** This is what operators expect, but it breaks the rule that the document decides, and the SDK falls back to localhost with no endpoint and ignores unknown variables, so the backend would need its own checks anyway.
- **A new `tz_ps_telemetry` package.** It adds a layer for one caller. `tz_ps_composer` already controls build order.
- **A delegating processor swapped at start and stop.** It keeps one processor attached, but this repository would then implement the SDK's processor interfaces and follow them across releases, for no difference a test can see.
- **Running telemetry-on scenarios in a child process.** No private state is reset, but each scenario pays for a new interpreter and its steps hide the process boundary.
- **Automatic FastAPI request spans.** These need their own scenarios and a decision on how a trace id relates to the per-request correlation id.

## Left to later work

- **DBOS export, and a bridge from Python `logging` to OTLP**, with runner-stack logging and NetCDF-import logging.
- **HTTP request spans**, with the correlation-id decision.
- **A bound on stop time with an unreachable endpoint.** It needs a number, and the number depends on the stop grace period of whatever runs the container. `backend/Dockerfile` sets none. Each signal with data pending can hold a stop for the exporter timeout.
- **The SDK's own warnings go to plain stderr.** An export failure is logged under the `opentelemetry` logger, which `logging_config.py` does not configure.
- **What a signal may carry.** No signal carries data yet. The first change that records a real span or log record decides what fields it may carry, because the endpoint is a new place data leaves the process.
