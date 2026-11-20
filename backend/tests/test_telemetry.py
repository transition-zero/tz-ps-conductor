from __future__ import annotations

import logging
import socket
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, get_logger, get_logger_provider
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk.trace import TracerProvider
from pydantic import HttpUrl

import tz_ps_conductor.telemetry as telemetry_module
from tests.support.otlp_receiver import OtlpReceiver
from tz_ps_conductor.errors import TelemetryConfigConflictError
from tz_ps_conductor.telemetry import TelemetryConfig, start_telemetry, stop_telemetry

# Bound and never listened on, for this worker's lifetime: an export to it is refused,
# and no receiver in another worker can take the port.
_UNLISTENED_SOCKET = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
_UNLISTENED_SOCKET.bind(("localhost", 0))


def _config() -> TelemetryConfig:
    port = _UNLISTENED_SOCKET.getsockname()[1]
    return TelemetryConfig(enabled=True, endpoint=HttpUrl(f"http://localhost:{port}"))


@contextmanager
def _running_telemetry(config: TelemetryConfig) -> Iterator[None]:
    start_telemetry(config)
    try:
        yield
    finally:
        stop_telemetry()


def test_stop_with_nothing_started_returns() -> None:
    stop_telemetry()


def test_a_second_start_before_a_stop_attaches_nothing() -> None:
    config = _config()
    with _running_telemetry(config):
        provider = trace.get_tracer_provider()
        start_telemetry(config)
        assert trace.get_tracer_provider() is provider
        assert isinstance(provider, TracerProvider)
        # A private attribute, because the SDK offers no public way to count attached
        # processors (checked against SDK 1.44.0).
        assert len(provider._active_span_processor._span_processors) == 1


def test_restarts_leave_one_span_processor_and_one_log_processor_attached() -> None:
    config = _config()
    start_telemetry(config)
    stop_telemetry()
    start_telemetry(config)
    stop_telemetry()
    with _running_telemetry(config):
        tracer_provider = trace.get_tracer_provider()
        logger_provider = get_logger_provider()
        assert isinstance(tracer_provider, TracerProvider)
        assert isinstance(logger_provider, LoggerProvider)
        assert len(tracer_provider._active_span_processor._span_processors) == 1
        assert len(logger_provider._multi_log_record_processor._log_record_processors) == 1


def test_a_delegating_processor_with_nothing_set_drops_what_it_receives() -> None:
    with OtlpReceiver() as receiver:
        start_telemetry(TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver.endpoint)))
        stop_telemetry()
        # Compared with what the stop itself delivered: its final flush re-exports any
        # cumulative counter an earlier test in this worker created.
        received_by_the_stop = (
            len(receiver.spans),
            len(receiver.data_points),
            len(receiver.log_records),
        )

        with trace.get_tracer("telemetry-unit-test").start_as_current_span("after-stop"):
            pass
        metrics.get_meter("telemetry-unit-test").create_counter("after-stop").add(1)
        get_logger("telemetry-unit-test").emit(LogRecord(body="after-stop"))
        trace.get_tracer_provider().force_flush()  # type: ignore[attr-defined]

        assert (
            len(receiver.spans),
            len(receiver.data_points),
            len(receiver.log_records),
        ) == received_by_the_stop


def test_a_start_that_fails_part_way_shuts_down_what_it_built(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # An earlier test in this worker may already hold the real providers, because tests
    # never reset them, so this checks that nothing changed, not that nothing is set.
    tracer_provider_before = trace.get_tracer_provider()
    logger_provider_before = get_logger_provider()
    meter_provider_before = metrics.get_meter_provider()
    threads_before = {thread.name for thread in threading.enumerate()}

    # The generic variable takes precedence over each signal's own, so only the metrics
    # one may be set for the failure to come after the span and log exporters are built.
    for name in (
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_TRACES_CREDENTIAL_PROVIDER",
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_LOGS_CREDENTIAL_PROVIDER",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(
        "OTEL_PYTHON_EXPORTER_OTLP_HTTP_METRICS_CREDENTIAL_PROVIDER", "not-a-provider"
    )

    with pytest.raises(RuntimeError):
        start_telemetry(_config())

    assert trace.get_tracer_provider() is tracer_provider_before
    assert get_logger_provider() is logger_provider_before
    assert metrics.get_meter_provider() is meter_provider_before
    threads_after = {thread.name for thread in threading.enumerate()}
    assert threads_after - threads_before == set()


def test_a_second_start_with_different_settings_is_refused() -> None:
    with OtlpReceiver() as receiver_a, OtlpReceiver() as receiver_b:
        config_a = TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver_a.endpoint))
        config_b = TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver_b.endpoint))
        with _running_telemetry(config_a):
            with pytest.raises(TelemetryConfigConflictError, match=str(receiver_a.port)):
                start_telemetry(config_b)

            with trace.get_tracer("telemetry-unit-test").start_as_current_span(
                "restart-conflict-check"
            ):
                pass
            trace.get_tracer_provider().force_flush()  # type: ignore[attr-defined]

            assert [span.name for span in receiver_a.spans] == ["restart-conflict-check"]
            assert receiver_b.has_received_nothing()


def test_a_disabled_start_while_telemetry_runs_is_refused() -> None:
    with OtlpReceiver() as receiver:
        config = TelemetryConfig(enabled=True, endpoint=HttpUrl(receiver.endpoint))
        with _running_telemetry(config), pytest.raises(TelemetryConfigConflictError):
            start_telemetry(TelemetryConfig())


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
    # The providers are only built on a first start, which an earlier test in this worker
    # has usually used up. The failure below comes while rebuilding them, before any is
    # set as the global provider.
    monkeypatch.setattr(telemetry_module, "_validate_no_foreign_provider", lambda: None)
    monkeypatch.setattr(telemetry_module._state, "providers", None)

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


def test_a_metric_temporality_preference_in_the_environment_is_honoured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE", "delta")
    pipeline = telemetry_module._ExportPipeline.build(_config())
    try:
        providers = telemetry_module._Providers.build(pipeline.metrics)
        try:
            temporality = {
                instrument.__name__: preference.name
                for instrument, preference in (
                    providers.metric_reader._instrument_class_temporality.items()
                )
            }
            assert temporality["_Counter"] == "DELTA"
            assert temporality["_Histogram"] == "DELTA"
        finally:
            providers.metric_reader.shutdown()
    finally:
        pipeline.shutdown()


def test_a_stop_that_fails_part_way_still_stops_every_signal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    config = _config()
    start_telemetry(config)
    providers = telemetry_module._state.providers
    assert providers is not None

    def _refuse_to_shut_down() -> None:
        raise RuntimeError("the span processor refuses to shut down")

    monkeypatch.setattr(providers.span_delegate, "shutdown", _refuse_to_shut_down)
    with pytest.raises(RuntimeError):
        stop_telemetry()
    monkeypatch.undo()

    assert providers.log_delegate._delegate is None
    assert providers.metric_delegate._delegate is None
    assert telemetry_module._state.active_config is None
    with _running_telemetry(config):
        assert telemetry_module._state.active_config == config


def test_a_start_that_fails_after_the_log_processor_shuts_it_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _refuse_to_build(*args: object, **kwargs: object) -> None:
        raise RuntimeError("the metric exporter refuses to build")

    monkeypatch.setattr(telemetry_module, "OTLPMetricExporter", _refuse_to_build)
    threads_before = set(threading.enumerate())

    with pytest.raises(RuntimeError):
        telemetry_module._ExportPipeline.build(_config())

    assert set(threading.enumerate()) - threads_before == set()


@pytest.mark.parametrize(
    ("config", "sdk_disabled", "message"),
    [
        (TelemetryConfig(), None, "telemetry is off"),
        (
            TelemetryConfig(enabled=True, endpoint=HttpUrl("http://localhost:4318")),
            None,
            "telemetry exports to http://localhost:4318/",
        ),
        (_config(), "true", "telemetry is off: OTEL_SDK_DISABLED is set"),
    ],
)
def test_the_service_logs_whether_telemetry_is_on(
    config: TelemetryConfig,
    sdk_disabled: str | None,
    message: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    if sdk_disabled is None:
        monkeypatch.delenv("OTEL_SDK_DISABLED", raising=False)
    else:
        monkeypatch.setenv("OTEL_SDK_DISABLED", sdk_disabled)

    with caplog.at_level(logging.INFO, logger="tz_ps_conductor.telemetry"):
        telemetry_module.log_telemetry_state(config)

    records = [r for r in caplog.records if r.name == "tz_ps_conductor.telemetry"]
    assert [(r.levelno, r.getMessage()) for r in records] == [(logging.INFO, message)]
