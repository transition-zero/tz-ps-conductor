from __future__ import annotations

import importlib.metadata
import threading
from typing import Any

import pytest
from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, get_logger, get_logger_provider
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk.trace import TracerProvider
from pydantic import HttpUrl

import tz_ps_composer.telemetry as telemetry_module
from tests.support.otlp_receiver import OtlpReceiver
from tz_ps_composer.errors import TelemetryConfigConflictError
from tz_ps_composer.telemetry import TelemetryConfig, start_telemetry, stop_telemetry


def _config(port: int = 4318) -> TelemetryConfig:
    return TelemetryConfig(enabled=True, endpoint=HttpUrl(f"http://localhost:{port}"))


def test_stop_with_nothing_started_returns() -> None:
    stop_telemetry()


def test_a_second_start_before_a_stop_attaches_nothing() -> None:
    config = _config()
    start_telemetry(config)
    try:
        provider = trace.get_tracer_provider()
        start_telemetry(config)
        assert trace.get_tracer_provider() is provider
        assert isinstance(provider, TracerProvider)
        # A private attribute, because the SDK offers no public way to count attached
        # processors (checked against SDK 1.44.0).
        assert len(provider._active_span_processor._span_processors) == 1
    finally:
        stop_telemetry()


def test_resource_names_the_service_and_its_installed_version() -> None:
    start_telemetry(_config())
    try:
        provider = trace.get_tracer_provider()
        assert isinstance(provider, TracerProvider)
        assert provider.resource.attributes["service.name"] == "tz-ps-composer"
        assert provider.resource.attributes["service.version"] == importlib.metadata.version(
            "tz-ps-composer-backend"
        )
    finally:
        stop_telemetry()


def test_restarts_leave_one_span_processor_and_one_log_processor_attached() -> None:
    config = _config()
    start_telemetry(config)
    stop_telemetry()
    start_telemetry(config)
    stop_telemetry()
    start_telemetry(config)
    try:
        tracer_provider = trace.get_tracer_provider()
        logger_provider = get_logger_provider()
        assert isinstance(tracer_provider, TracerProvider)
        assert isinstance(logger_provider, LoggerProvider)
        assert len(tracer_provider._active_span_processor._span_processors) == 1
        assert len(logger_provider._multi_log_record_processor._log_record_processors) == 1
    finally:
        stop_telemetry()


def test_a_delegating_processor_with_nothing_set_drops_what_it_receives() -> None:
    config = _config()
    start_telemetry(config)
    stop_telemetry()

    # Nothing is attached now (stopped above); recording each signal must not raise,
    # and nothing is there to receive any of them.
    with trace.get_tracer("telemetry-unit-test").start_as_current_span("after-stop"):
        pass
    metrics.get_meter("telemetry-unit-test").create_counter("after-stop").add(1)
    get_logger("telemetry-unit-test").emit(LogRecord(body="after-stop"))


def test_a_start_that_fails_part_way_shuts_down_what_it_built(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # An earlier test in this worker may already hold the real providers, because tests
    # never reset them, so this checks that nothing changed, not that nothing is set.
    tracer_provider_before = trace.get_tracer_provider()
    logger_provider_before = get_logger_provider()
    meter_provider_before = metrics.get_meter_provider()
    threads_before = {thread.name for thread in threading.enumerate()}

    monkeypatch.setenv("OTEL_EXPORTER_OTLP_TIMEOUT", "not-a-number")

    with pytest.raises(ValueError):
        start_telemetry(_config())

    assert trace.get_tracer_provider() is tracer_provider_before
    assert get_logger_provider() is logger_provider_before
    assert metrics.get_meter_provider() is meter_provider_before
    threads_after = {thread.name for thread in threading.enumerate()}
    assert threads_after - threads_before == set()


def test_a_second_start_with_different_settings_is_refused() -> None:
    receiver_a = OtlpReceiver()
    receiver_b = OtlpReceiver()
    try:
        config_a = TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver_a.endpoint))
        config_b = TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver_b.endpoint))
        start_telemetry(config_a)
        try:
            with pytest.raises(TelemetryConfigConflictError, match=str(receiver_a.port)):
                start_telemetry(config_b)

            with trace.get_tracer("telemetry-unit-test").start_as_current_span(
                "restart-conflict-check"
            ):
                pass
            trace.get_tracer_provider().force_flush()  # type: ignore[attr-defined]

            assert [span.name for span in receiver_a.spans] == ["restart-conflict-check"]
            assert receiver_b.has_received_nothing()
        finally:
            stop_telemetry()
    finally:
        receiver_a.close()
        receiver_b.close()


def test_a_disabled_start_while_telemetry_runs_is_refused() -> None:
    receiver = OtlpReceiver()
    try:
        start_telemetry(TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver.endpoint)))
        try:
            with pytest.raises(TelemetryConfigConflictError):
                start_telemetry(TelemetryConfig())
        finally:
            stop_telemetry()
    finally:
        receiver.close()


def test_a_start_that_fails_on_a_later_artifact_still_shuts_down_the_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _refuse_to_build(*args: object, **kwargs: object) -> None:
        raise RuntimeError("the log exporter refuses to build")

    monkeypatch.setattr(telemetry_module, "OTLPLogExporter", _refuse_to_build)

    with pytest.raises(RuntimeError):
        telemetry_module.start_telemetry(_config())

    # The span batch processor was already built (and its thread started) before the
    # log exporter failed; a real shutdown call is what stops that thread.
    assert "OtelBatchSpanRecordProcessor" not in {t.name for t in threading.enumerate()}


def test_a_start_that_fails_after_the_metric_exporter_shuts_it_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The meter provider is only built on a first start, which an earlier test in this
    # worker has usually used up. Resetting the state is safe because the failure below
    # comes before any global is set.
    monkeypatch.setattr(telemetry_module, "_validate_no_foreign_provider", lambda: None)
    monkeypatch.setattr(telemetry_module._state, "tracer_provider", None)

    def _refuse_to_build(*args: object, **kwargs: object) -> None:
        raise RuntimeError("the meter provider refuses to build")

    monkeypatch.setattr(telemetry_module, "MeterProvider", _refuse_to_build)

    shutdown_calls: list[str] = []

    class _RecordingExporter(OTLPMetricExporter):
        def shutdown(self, timeout_millis: float = 30000, **kwargs: Any) -> None:
            shutdown_calls.append("metric-exporter")
            super().shutdown(timeout_millis, **kwargs)

    monkeypatch.setattr(telemetry_module, "OTLPMetricExporter", _RecordingExporter)

    with pytest.raises(RuntimeError):
        telemetry_module.start_telemetry(_config())

    assert shutdown_calls == ["metric-exporter"]
