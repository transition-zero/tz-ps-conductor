from __future__ import annotations

import json
import socket
import subprocess
import sys
from collections.abc import Generator, Mapping
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, get_logger, get_logger_provider
from pydantic import HttpUrl
from tz_ps_http.app import build_app

from tests.support.api_client import build_config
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
def service(tmp_path: Path, default_storage: dict[str, object]) -> Generator[TelemetryContext]:
    context = TelemetryContext(
        stack=ExitStack(), storage_root=tmp_path / "storage", default_storage=default_storage
    )
    yield context
    context.stack.close()
    if context.receiver is not None:
        context.receiver.close()


def _get_tracer() -> trace.Tracer:
    return trace.get_tracer("telemetry_setup")


def _get_meter() -> metrics.Meter:
    return metrics.get_meter("telemetry_setup")


def _get_logger() -> Any:
    return get_logger("telemetry_setup")


def _flush_providers() -> None:
    for provider in (
        trace.get_tracer_provider(),
        metrics.get_meter_provider(),
        _get_logger_provider(),
    ):
        flush = getattr(provider, "force_flush", None)
        if flush is not None:
            flush()


def _get_logger_provider() -> Any:
    return get_logger_provider()


def _record_all_three(context: TelemetryContext) -> None:
    with _get_tracer().start_as_current_span("telemetry-check") as span:
        context.last_span_is_recording = span.is_recording()
    # Not the counter name the metric scenario checks: a counter is cumulative for the
    # life of the process, because providers are never reset between tests, so a shared
    # name would carry an earlier scenario's count into that one.
    _get_meter().create_counter("telemetry.generic-check").add(1)
    _get_logger().emit(LogRecord(body="telemetry-check"))


def _build_env_config(context: TelemetryContext) -> dict[str, object]:
    sections: dict[str, Mapping[str, object]] = {
        "storage": {"root_path": str(context.storage_root)}
    }
    if context.pending_config:
        sections["telemetry"] = context.pending_config
    return build_config(context.default_storage, sections)


def _start_in_process(context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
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


def _start_service(context: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    if context.run_in_child_process:
        _start_via_child(context)
    else:
        _start_in_process(context, monkeypatch)


def _find_closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("localhost", 0))
        return int(sock.getsockname()[1])


def _enable_receiver(service: TelemetryContext, endpoint: str | None = None) -> OtlpReceiver:
    receiver = OtlpReceiver()
    service.receiver = receiver
    resolved = (
        receiver.endpoint if endpoint is None else endpoint.replace("<port>", str(receiver.port))
    )
    service.pending_config = TelemetryConfig(enabled=True, endpoint=HttpUrl(resolved)).model_dump(
        mode="json"
    )
    return receiver


def _start_or_fail(service: TelemetryContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_service(service, monkeypatch)
    assert service.started, service.error


def _end_span(name: str) -> None:
    with _get_tracer().start_as_current_span(name):
        pass


def test_an_unconfigured_service_sends_no_telemetry(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    service.run_in_child_process = True
    # Stands in for the SDK's default of localhost:4318, which a fixed port would share
    # with every other test worker.
    service.receiver = OtlpReceiver()
    service.env_overrides["OTEL_EXPORTER_OTLP_ENDPOINT"] = service.receiver.endpoint

    # Act
    _start_or_fail(service, monkeypatch)

    # Assert
    assert service.last_span_is_recording is False
    assert service.child_result is not None
    assert service.child_result.get("status_code") == 200, service.child_result
    assert service.receiver.has_received_nothing()


def test_telemetry_that_is_configured_but_switched_off_sends_nothing(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    service.receiver = OtlpReceiver()
    service.pending_config = {"enabled": False, "endpoint": service.receiver.endpoint}
    service.run_in_child_process = True

    # Act
    _start_or_fail(service, monkeypatch)

    # Assert
    assert service.last_span_is_recording is False
    assert service.receiver.has_received_nothing()


def test_the_sdk_disable_variable_switches_telemetry_off_even_when_the_config_enables_it(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    service.env_overrides["OTEL_SDK_DISABLED"] = "true"
    service.run_in_child_process = True
    receiver = _enable_receiver(service)

    # Act
    _start_or_fail(service, monkeypatch)

    # Assert
    assert service.last_span_is_recording is False
    assert receiver.has_received_nothing()


def test_an_unconfigured_service_leaves_a_provider_set_by_another_component_alone(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    service.foreign_providers.add("tracer")
    service.run_in_child_process = True

    # Act
    _start_service(service, monkeypatch)

    # Assert
    result = service.child_result or {}
    assert result.get("status_code") == 200, result
    resource = result.get("tracer_provider_resource") or {}
    assert resource.get("service.name") == "foreign-tracer", result


def test_a_span_reaches_the_configured_endpoint_after_the_durable_runner_has_started(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)

    # Act
    _end_span("telemetry-check")
    _flush_providers()

    # Assert
    matching = [span for span in receiver.spans if span.name == "telemetry-check"]
    assert len(matching) == 1, receiver.spans
    assert matching[0].resource_attributes.get("service.name") == "tz-ps-conductor", matching


def test_a_metric_reaches_the_configured_endpoint(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)

    # Act
    _get_meter().create_counter("telemetry.check").add(1)
    _flush_providers()

    # Assert
    matching = [point for point in receiver.data_points if point.metric_name == "telemetry.check"]
    assert matching and matching[-1].value == 1, receiver.data_points


def test_a_log_record_emitted_through_the_logs_api_reaches_the_configured_endpoint(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)

    # Act
    _get_logger().emit(LogRecord(body="telemetry-check"))
    _flush_providers()

    # Assert
    matching = [record for record in receiver.log_records if record.body == "telemetry-check"]
    assert len(matching) == 1, receiver.log_records


def test_exported_telemetry_names_the_service_and_its_version(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)

    # Act
    _record_all_three(service)
    _flush_providers()

    # Assert
    assert receiver.spans and receiver.data_points and receiver.log_records
    for record in (*receiver.spans, *receiver.data_points, *receiver.log_records):
        assert record.resource_attributes.get("service.name") == "tz-ps-conductor", record
        assert record.resource_attributes.get("service.version") == get_release().version, record


def test_telemetry_recorded_before_the_service_stops_is_exported_when_it_stops(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)
    _record_all_three(service)

    # Act
    service.stack.close()

    # Assert
    assert receiver.spans and receiver.data_points and receiver.log_records


def test_a_second_start_in_the_same_process_exports_each_span_once(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    _start_or_fail(service, monkeypatch)
    service.stack.close()
    service.stack = ExitStack()
    _start_or_fail(service, monkeypatch)

    # Act
    _end_span("restart-check")
    _flush_providers()

    # Assert
    matching = [span for span in receiver.spans if span.name == "restart-check"]
    assert len(matching) == 1, receiver.spans


@pytest.mark.parametrize(
    ("endpoint", "prefix"),
    [
        ("http://localhost:<port>", ""),
        ("http://localhost:<port>/", ""),
        ("http://localhost:<port>/tenant/otlp", "/tenant/otlp"),
        ("http://localhost:<port>/tenant/otlp/", "/tenant/otlp"),
    ],
    ids=["root", "root-with-slash", "prefix", "prefix-with-slash"],
)
def test_signals_reach_the_receiver_under_the_endpoint_s_own_path(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch, endpoint: str, prefix: str
) -> None:
    # Arrange
    receiver = _enable_receiver(service, endpoint)
    _start_or_fail(service, monkeypatch)

    # Act
    _record_all_three(service)
    _flush_providers()

    # Assert
    assert [span.path for span in receiver.spans] == [f"{prefix}/v1/traces"]
    # Membership, not equality: a counter is cumulative for the life of the process,
    # so an earlier test's counter is reported again on every later collection.
    assert f"{prefix}/v1/metrics" in {point.path for point in receiver.data_points}
    # A set: the service's own log records are exported beside the one the test emits.
    assert {record.path for record in receiver.log_records} == {f"{prefix}/v1/logs"}


@pytest.mark.parametrize(
    ("config", "named"),
    [
        ({"enabled": True}, ("endpoint", "missing")),
        ({"endpoint": "not a url"}, ("not a url",)),
        ({"endpiont": "x"}, ("endpiont",)),
        ({"enabled": True, "endpoint": "http://localhost:4318/?tenant=a"}, ("query string",)),
        ({"enabled": True, "endpoint": "http://localhost:4318/#otlp"}, ("fragment",)),
        ({"enabled": True, "endpoint": ENDPOINT_WITH_CREDENTIALS}, ("credentials",)),
    ],
    ids=["no-endpoint", "not-a-url", "unknown-setting", "query-string", "fragment", "credentials"],
)
def test_invalid_telemetry_configuration_stops_the_service_starting(
    service: TelemetryContext,
    monkeypatch: pytest.MonkeyPatch,
    config: dict[str, object],
    named: tuple[str, ...],
) -> None:
    # Arrange
    service.pending_config = config

    # Act
    _start_service(service, monkeypatch)

    # Assert
    assert service.started is False, service.child_result or service.error
    error = service.error or ""
    for substring in named:
        assert substring in error, error
    assert "secret" not in error, error


def test_an_unreachable_endpoint_does_not_stop_the_service_or_fail_a_request(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    reference_root = tmp_path / "reference-storage"
    config = build_config(service.default_storage, {"storage": {"root_path": str(reference_root)}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    with TestClient(build_app()) as reference:
        reference_body = reference.get("/api/frameworks").json()
    clear_dependencies()
    service.pending_config = TelemetryConfig(
        enabled=True, endpoint=HttpUrl(f"http://localhost:{_find_closed_port()}")
    ).model_dump(mode="json")
    # Seconds. At the default of ten, the shutdown's retries to the closed port hold the
    # test's teardown for about twenty.
    service.env_overrides["OTEL_EXPORTER_OTLP_TIMEOUT"] = "1"
    _start_or_fail(service, monkeypatch)
    _end_span("unreachable-endpoint-check")
    assert service.client is not None

    # Act
    response = service.client.get("/api/frameworks")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json() == reference_body


@pytest.mark.parametrize(
    ("signal", "provider_type"),
    [("tracer", "TracerProvider"), ("meter", "MeterProvider"), ("logger", "LoggerProvider")],
)
def test_a_provider_set_by_another_component_stops_an_enabled_service_starting(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch, signal: str, provider_type: str
) -> None:
    # Arrange
    service.foreign_providers.add(signal)
    service.run_in_child_process = True
    _enable_receiver(service)

    # Act
    _start_service(service, monkeypatch)

    # Assert
    assert service.started is False, service.child_result or service.error
    assert provider_type in (service.error or ""), service.error


def test_a_startup_that_fails_after_telemetry_has_started_stops_telemetry(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    receiver = _enable_receiver(service)
    blocked = tmp_path / "blocked-storage"
    blocked.write_text("", encoding="utf-8")
    service.storage_root = blocked

    # Act
    _start_service(service, monkeypatch)

    # Assert
    assert service.started is False, service.error
    _end_span("after-failed-start")
    _flush_providers()
    assert not any(span.name == "after-failed-start" for span in receiver.spans)


def test_a_start_that_fails_part_way_leaves_nothing_set_up(
    service: TelemetryContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _enable_receiver(service)
    # The generic variable takes precedence over each signal's own, so only the metrics
    # one may be set for the failure to come after the span and log exporters are built.
    for name in (
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_TRACES_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_LOGS_CREDENTIAL_PROVIDER",
    ):
        monkeypatch.delenv(name, raising=False)
    service.env_overrides["OTEL_PYTHON_EXPORTER_OTLP_HTTP_METRICS_CREDENTIAL_PROVIDER"] = (
        "not-a-provider"
    )
    service.run_in_child_process = True

    # Act
    _start_service(service, monkeypatch)

    # Assert
    assert service.started is False, service.child_result or service.error
    result = service.child_result or {}
    for key in (
        "final_tracer_provider_type",
        "final_meter_provider_type",
        "final_logger_provider_type",
    ):
        assert result.get(key) in _PROXY_PROVIDER_TYPE_NAMES, result
    assert result.get("export_threads_running") is False, result
