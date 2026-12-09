from __future__ import annotations

import json
import re
import socket
import subprocess
import sys
from collections.abc import Callable, Generator, Mapping
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, get_logger, get_logger_provider
from pydantic import HttpUrl
from pytest_bdd import given, parsers, then, when
from tz_ps_http.app import build_app

from tests.steps.api_client import build_config
from tests.support.otlp_receiver import OtlpReceiver
from tests.support.telemetry_endpoints import ENDPOINT_WITH_CREDENTIALS
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.release import get_release
from tz_ps_conductor.telemetry import TelemetryConfig

_CHILD = Path(__file__).resolve().parent.parent / "support" / "telemetry_child.py"

# The proxy types the API hands out before any real provider is set (checked against
# opentelemetry-api/-sdk 1.44.0). Two of the three live under a private module, so this
# checks the class name rather than importing it.
_PROXY_PROVIDER_TYPE_NAMES = frozenset(
    {"ProxyTracerProvider", "_ProxyMeterProvider", "ProxyLoggerProvider"}
)

_PROVIDER_TYPE_BY_SIGNAL = {
    "tracer": "TracerProvider",
    "meter": "MeterProvider",
    "logger": "LoggerProvider",
}

_FAULT_BUILDERS: dict[str, Callable[[TelemetryContext], None]] = {
    "enables telemetry and gives no endpoint": lambda c: c.pending_config.update({"enabled": True}),
    'gives the endpoint "not a url"': lambda c: c.pending_config.update({"endpoint": "not a url"}),
    'holds a telemetry setting the backend does not know, "endpiont"': (
        lambda c: c.pending_config.update({"endpiont": "x"})
    ),
    'gives the endpoint "http://localhost:4318/?tenant=a"': lambda c: c.pending_config.update(
        {"enabled": True, "endpoint": "http://localhost:4318/?tenant=a"}
    ),
    'gives the endpoint "http://localhost:4318/#otlp"': lambda c: c.pending_config.update(
        {"enabled": True, "endpoint": "http://localhost:4318/#otlp"}
    ),
    f'gives the endpoint "{ENDPOINT_WITH_CREDENTIALS}"': lambda c: c.pending_config.update(
        {"enabled": True, "endpoint": ENDPOINT_WITH_CREDENTIALS}
    ),
}

_NAMED_SUBSTRINGS: dict[str, tuple[str, ...]] = {
    "the missing endpoint": ("endpoint", "missing"),
    'the endpoint value "not a url"': ("not a url",),
    'the setting "endpiont"': ("endpiont",),
    "the query string in the endpoint": ("query string",),
    "the fragment in the endpoint": ("fragment",),
    "the credentials in the endpoint": ("credentials",),
}

_PROVIDER_ALREADY_SET = re.compile(r"^the (tracer|meter|logger) provider that is already set$")


@dataclass
class TelemetryContext:
    stack: ExitStack
    storage_root: Path
    client: TestClient | None = None
    response: Response | None = None
    receiver: OtlpReceiver | None = None
    pending_config: dict[str, object] = field(default_factory=dict)
    run_in_child_process: bool = False
    foreign_providers: set[str] = field(default_factory=set)
    env_overrides: dict[str, str] = field(default_factory=dict)
    started: bool | None = None
    error: str | None = None
    child_result: dict[str, Any] | None = None
    last_span_is_recording: bool | None = None
    reference_body: object = None
    default_storage: dict[str, object] = field(default_factory=dict)


@pytest.fixture
def telemetry_context(
    tmp_path: Path, default_storage: dict[str, object]
) -> Generator[TelemetryContext]:
    context = TelemetryContext(
        stack=ExitStack(), storage_root=tmp_path / "storage", default_storage=default_storage
    )
    yield context
    context.stack.close()
    if context.receiver is not None:
        context.receiver.close()


def _tracer() -> trace.Tracer:
    return trace.get_tracer("telemetry_setup")


def _meter() -> metrics.Meter:
    return metrics.get_meter("telemetry_setup")


def _logger() -> Any:
    return get_logger("telemetry_setup")


def _flush_providers() -> None:
    for provider in (trace.get_tracer_provider(), metrics.get_meter_provider(), _logger_provider()):
        flush = getattr(provider, "force_flush", None)
        if flush is not None:
            flush()


def _logger_provider() -> Any:
    return get_logger_provider()


def _record_all_three(context: TelemetryContext) -> None:
    with _tracer().start_as_current_span("telemetry-check") as span:
        context.last_span_is_recording = span.is_recording()
    # Not the counter name the metric scenario checks: a counter is cumulative for the
    # life of the process, because providers are never reset between tests, so a shared
    # name would carry an earlier scenario's count into that one.
    _meter().create_counter("telemetry.generic-check").add(1)
    _logger().emit(LogRecord(body="telemetry-check"))


def _build_env_config(context: TelemetryContext) -> dict[str, object]:
    sections: dict[str, Mapping[str, object]] = {
        "storage": {"root_path": str(context.storage_root)}
    }
    if context.pending_config:
        sections["telemetry"] = context.pending_config
    return build_config(context.default_storage, sections)


def _attempt_start_in_process(context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps(_build_env_config(context)))
    for key, value in context.env_overrides.items():
        monkeypatch.setenv(key, value)
    clear_dependencies()
    try:
        context.client = context.stack.enter_context(TestClient(build_app()))
        context.started = True
        context.error = None
    except Exception as exc:  # the scenario's own Then narrows this
        context.started = False
        context.error = str(exc)


def _start_via_child(context: TelemetryContext) -> None:
    manifest = {
        "config": _build_env_config(context),
        "foreign_providers": sorted(context.foreign_providers),
        "env": context.env_overrides,
    }
    work_dir = context.storage_root.parent
    work_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = work_dir / "manifest.json"
    result_path = work_dir / "result.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, str(_CHILD), str(manifest_path), str(result_path)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if result_path.exists():
        result = json.loads(result_path.read_text(encoding="utf-8"))
    else:
        result = {"started": False, "error": (completed.stderr or completed.stdout).strip()}
    context.child_result = result
    context.started = bool(result.get("started", False))
    context.error = result.get("error")
    context.last_span_is_recording = result.get("span_is_recording")


def _dispatch_start(context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    if context.run_in_child_process:
        _start_via_child(context)
    else:
        _attempt_start_in_process(context, monkeypatch)


def _closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("localhost", 0))
        return int(sock.getsockname()[1])


@given("no telemetry configuration")
def _(telemetry_context: TelemetryContext) -> None:
    telemetry_context.run_in_child_process = True


@given("an OTLP receiver that the OpenTelemetry endpoint variable points at")
def _(telemetry_context: TelemetryContext) -> None:
    # Stands in for the SDK's default of localhost:4318, which a fixed port would share
    # with every other test worker.
    telemetry_context.receiver = OtlpReceiver()
    telemetry_context.env_overrides["OTEL_EXPORTER_OTLP_ENDPOINT"] = (
        telemetry_context.receiver.endpoint
    )


@given(
    "telemetry configuration that names the endpoint of an OTLP receiver and switches telemetry off"
)
def _(telemetry_context: TelemetryContext) -> None:
    telemetry_context.receiver = OtlpReceiver()
    telemetry_context.pending_config = {
        "enabled": False,
        "endpoint": telemetry_context.receiver.endpoint,
    }
    telemetry_context.run_in_child_process = True


@given(
    parsers.parse("another component has already set the global OpenTelemetry {signal} provider")
)
def _(telemetry_context: TelemetryContext, signal: str) -> None:
    telemetry_context.foreign_providers.add(signal)
    telemetry_context.run_in_child_process = True


@given("telemetry is enabled with the endpoint of an OTLP receiver")
def _(telemetry_context: TelemetryContext) -> None:
    telemetry_context.receiver = OtlpReceiver()
    telemetry_context.pending_config = TelemetryConfig(
        enabled=True, endpoint=HttpUrl(telemetry_context.receiver.endpoint)
    ).model_dump(mode="json")


@given(parsers.parse('telemetry is enabled with the endpoint "{endpoint}" of an OTLP receiver'))
def _(telemetry_context: TelemetryContext, endpoint: str) -> None:
    telemetry_context.receiver = OtlpReceiver()
    resolved = endpoint.replace("<port>", str(telemetry_context.receiver.port))
    telemetry_context.pending_config = TelemetryConfig(
        enabled=True, endpoint=HttpUrl(resolved)
    ).model_dump(mode="json")


@given("telemetry is enabled with an OTLP endpoint on localhost where nothing listens")
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    reference_root = tmp_path / "reference-storage"
    config = build_config(
        telemetry_context.default_storage, {"storage": {"root_path": str(reference_root)}}
    )
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    with TestClient(build_app()) as client:
        telemetry_context.reference_body = client.get("/api/frameworks").json()
    clear_dependencies()

    telemetry_context.pending_config = TelemetryConfig(
        enabled=True, endpoint=HttpUrl(f"http://localhost:{_closed_port()}")
    ).model_dump(mode="json")
    # Seconds. At the default of ten, the shutdown's retries to the closed port hold the
    # scenario's teardown for about twenty.
    telemetry_context.env_overrides["OTEL_EXPORTER_OTLP_TIMEOUT"] = "1"


@given(
    parsers.parse(
        'the OpenTelemetry metric exporter credential provider variable is set to "{value}"'
    )
)
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    # The generic variable takes precedence over each signal's own, so only the metrics
    # one may be set for the failure to come after the span and log exporters are built.
    for name in (
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_TRACES_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_LOGS_CREDENTIAL_PROVIDER",
    ):
        monkeypatch.delenv(name, raising=False)
    telemetry_context.env_overrides[
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_METRICS_CREDENTIAL_PROVIDER"
    ] = value
    telemetry_context.run_in_child_process = True


@given(parsers.parse('the OpenTelemetry SDK disable variable is set to "{value}"'))
def _(telemetry_context: TelemetryContext, value: str) -> None:
    telemetry_context.env_overrides["OTEL_SDK_DISABLED"] = value
    telemetry_context.run_in_child_process = True


@given("a storage root that cannot be opened")
def _(telemetry_context: TelemetryContext, tmp_path: Path) -> None:
    blocked = tmp_path / "blocked-storage"
    blocked.write_text("", encoding="utf-8")
    telemetry_context.storage_root = blocked


@given(parsers.re(r"^telemetry configuration that (?P<fault>.+)$"))
def _(telemetry_context: TelemetryContext, fault: str) -> None:
    _FAULT_BUILDERS[fault](telemetry_context)


@given("the service has started")
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch_start(telemetry_context, monkeypatch)
    assert telemetry_context.started, telemetry_context.error


@given("the service has started, which builds the durable runner")
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch_start(telemetry_context, monkeypatch)
    assert telemetry_context.started, telemetry_context.error


@given("the service has started, stopped and started again in this process")
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _attempt_start_in_process(telemetry_context, monkeypatch)
    assert telemetry_context.started, telemetry_context.error
    telemetry_context.stack.close()
    telemetry_context.stack = ExitStack()
    _attempt_start_in_process(telemetry_context, monkeypatch)
    assert telemetry_context.started, telemetry_context.error


@given(
    "a span, a metric data point and a log record have been recorded through the "
    "OpenTelemetry API with no flush asked for"
)
def _(telemetry_context: TelemetryContext) -> None:
    _record_all_three(telemetry_context)


@given("a span has been ended through the OpenTelemetry API")
def _(telemetry_context: TelemetryContext) -> None:
    with _tracer().start_as_current_span("unreachable-endpoint-check"):
        pass


@when("the service starts")
def _(telemetry_context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch_start(telemetry_context, monkeypatch)


@when("a span, a metric data point and a log record are recorded through the OpenTelemetry API")
def _(telemetry_context: TelemetryContext) -> None:
    if telemetry_context.run_in_child_process:
        return  # the child already recorded these as part of starting
    _record_all_three(telemetry_context)


@when(parsers.parse('a span named "{name}" is ended through the OpenTelemetry API'))
def _(telemetry_context: TelemetryContext, name: str) -> None:
    with _tracer().start_as_current_span(name):
        pass


@when(
    parsers.parse(
        'a counter named "{name}" is incremented by 1 through the OpenTelemetry metrics API'
    )
)
def _(telemetry_context: TelemetryContext, name: str) -> None:
    _meter().create_counter(name).add(1)


@when(
    parsers.parse(
        'a log record with the body "{body}" is emitted through the OpenTelemetry logs API'
    )
)
def _(telemetry_context: TelemetryContext, body: str) -> None:
    _logger().emit(LogRecord(body=body))


@when("the service stops")
def _(telemetry_context: TelemetryContext) -> None:
    telemetry_context.stack.close()


@when("a client requests GET /api/frameworks")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.client is not None
    telemetry_context.response = telemetry_context.client.get("/api/frameworks")


@then("the span reports that it is not recording")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.last_span_is_recording is False


@then("the service answers GET /api/frameworks with 200")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.child_result is not None
    assert telemetry_context.child_result.get("status_code") == 200, telemetry_context.child_result


@then("the receiver has received no telemetry after the service stops")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.receiver is not None
    assert telemetry_context.receiver.has_received_nothing()


@then("the global tracer provider is still the one the other component set")
def _(telemetry_context: TelemetryContext) -> None:
    result = telemetry_context.child_result or {}
    resource = result.get("tracer_provider_resource") or {}
    assert resource.get("service.name") == "foreign-tracer", result


@then(
    parsers.parse(
        'the receiver receives exactly one span named "{name}" once pending telemetry is flushed'
    )
)
def _(telemetry_context: TelemetryContext, name: str) -> None:
    _flush_providers()
    assert telemetry_context.receiver is not None
    matching = [span for span in telemetry_context.receiver.spans if span.name == name]
    assert len(matching) == 1, telemetry_context.receiver.spans


@then(parsers.parse('that span carries the service.name resource attribute "{value}"'))
def _(telemetry_context: TelemetryContext, value: str) -> None:
    assert telemetry_context.receiver is not None
    span = telemetry_context.receiver.spans[-1]
    assert span.resource_attributes.get("service.name") == value, span


@then(
    parsers.parse(
        'the receiver receives a data point for counter "{name}" with the value '
        "{value:d} once pending telemetry is flushed"
    )
)
def _(telemetry_context: TelemetryContext, name: str, value: int) -> None:
    _flush_providers()
    assert telemetry_context.receiver is not None
    matching = [
        point for point in telemetry_context.receiver.data_points if point.metric_name == name
    ]
    assert matching and matching[-1].value == value, telemetry_context.receiver.data_points


@then(
    parsers.parse(
        'the receiver receives exactly one log record with the body "{body}" '
        "once pending telemetry is flushed"
    )
)
def _(telemetry_context: TelemetryContext, body: str) -> None:
    _flush_providers()
    assert telemetry_context.receiver is not None
    matching = [record for record in telemetry_context.receiver.log_records if record.body == body]
    assert len(matching) == 1, telemetry_context.receiver.log_records


@then(
    parsers.parse(
        "all three signals the receiver receives once pending telemetry is flushed "
        'carry the service.name resource attribute "{value}"'
    )
)
def _(telemetry_context: TelemetryContext, value: str) -> None:
    _flush_providers()
    receiver = telemetry_context.receiver
    assert receiver is not None
    assert receiver.spans and receiver.data_points and receiver.log_records
    for record in (*receiver.spans, *receiver.data_points, *receiver.log_records):
        assert record.resource_attributes.get("service.name") == value, record


@then("all three carry a service.version resource attribute equal to the version the app reports")
def _(telemetry_context: TelemetryContext) -> None:
    expected = get_release().version
    receiver = telemetry_context.receiver
    assert receiver is not None
    for record in (*receiver.spans, *receiver.data_points, *receiver.log_records):
        assert record.resource_attributes.get("service.version") == expected, record


@then("the receiver has received all three by the time the stop completes")
def _(telemetry_context: TelemetryContext) -> None:
    receiver = telemetry_context.receiver
    assert receiver is not None
    assert receiver.spans and receiver.data_points and receiver.log_records


@then(
    parsers.re(
        r'^the receiver receives them at "(?P<traces_path>[^"]*)", '
        r'"(?P<metrics_path>[^"]*)" and "(?P<logs_path>[^"]*)" once pending telemetry is flushed$'
    )
)
def _(
    telemetry_context: TelemetryContext, traces_path: str, metrics_path: str, logs_path: str
) -> None:
    _flush_providers()
    receiver = telemetry_context.receiver
    assert receiver is not None
    assert [span.path for span in receiver.spans] == [traces_path]
    # Membership, not equality: a counter is cumulative for the life of the process,
    # so an earlier scenario's counter is reported again on every later collection.
    assert metrics_path in {point.path for point in receiver.data_points}
    # A set: the service's own log records are exported beside the one the scenario emits.
    assert {record.path for record in receiver.log_records} == {logs_path}


@then("the service does not start")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.started is False, (
        telemetry_context.child_result or telemetry_context.error
    )


@then(parsers.re(r"^the startup error names (?P<rest>.+)$"))
def _(telemetry_context: TelemetryContext, rest: str) -> None:
    error = telemetry_context.error or ""
    already_set = _PROVIDER_ALREADY_SET.match(rest)
    if already_set is not None:
        expected_type = _PROVIDER_TYPE_BY_SIGNAL[already_set.group(1)]
        assert expected_type in error, error
        return
    substrings = _NAMED_SUBSTRINGS.get(rest)
    assert substrings is not None, f"no expectation registered for {rest!r}"
    for substring in substrings:
        assert substring in error, error
    if rest == "the credentials in the endpoint":
        assert "secret" not in error, error


@then("the service answers 200")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.response is not None
    assert telemetry_context.response.status_code == 200


@then("the response body is the same as an unconfigured service answers")
def _(telemetry_context: TelemetryContext) -> None:
    assert telemetry_context.response is not None
    assert telemetry_context.response.json() == telemetry_context.reference_body


@then(
    parsers.parse(
        'a span named "{name}" ended through the OpenTelemetry API afterwards is not '
        "received once pending telemetry is flushed"
    )
)
def _(telemetry_context: TelemetryContext, name: str) -> None:
    with _tracer().start_as_current_span(name):
        pass
    _flush_providers()
    assert telemetry_context.receiver is not None
    assert not any(span.name == name for span in telemetry_context.receiver.spans)


@then(
    "the global tracer, meter and logger providers are still the OpenTelemetry API's "
    "proxy providers"
)
def _(telemetry_context: TelemetryContext) -> None:
    result = telemetry_context.child_result or {}
    for key in (
        "final_tracer_provider_type",
        "final_meter_provider_type",
        "final_logger_provider_type",
    ):
        assert result.get(key) in _PROXY_PROVIDER_TYPE_NAMES, result


@then("no OpenTelemetry export thread is running")
def _(telemetry_context: TelemetryContext) -> None:
    result = telemetry_context.child_result or {}
    assert result.get("export_threads_running") is False, result
