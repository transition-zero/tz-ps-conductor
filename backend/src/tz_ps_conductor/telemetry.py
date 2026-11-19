from __future__ import annotations

import functools
import logging
import os
import threading
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any, ClassVar, Literal, Self, override

from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, SeverityNumber, get_logger_provider, set_logger_provider
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk._logs import LoggerProvider, LogRecordProcessor, ReadWriteLogRecord
from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import (
    MetricExporter,
    MetricExportResult,
    MetricsData,
    PeriodicExportingMetricReader,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import Span
from pydantic import (
    ConfigDict,
    HttpUrl,
    ValidationError,
    ValidatorFunctionWrapHandler,
    field_validator,
    model_validator,
)
from tz_ps_durable_runner import APP_NAME
from tz_ps_models import Config
from tz_ps_ports import build_log_context

from tz_ps_conductor.errors import (
    TelemetryConfigConflictError,
    TelemetryProviderAlreadySetError,
)
from tz_ps_conductor.logging_config import configure_log_export
from tz_ps_conductor.release import get_release

# The proxy types the API hands out before any real provider is set (checked against
# opentelemetry-api/-sdk 1.44.0). Two of the three live under a private module, so this
# checks the class name rather than importing it.
_PROXY_TRACER_PROVIDER = "ProxyTracerProvider"
_PROXY_METER_PROVIDER = "_ProxyMeterProvider"
_PROXY_LOGGER_PROVIDER = "ProxyLoggerProvider"


class TelemetryConfig(Config):
    key: ClassVar[str] = "telemetry"

    # An endpoint can carry a password, and pydantic otherwise repeats the raw input in
    # every validation error, which then reaches the startup error and the log.
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    enabled: bool = False
    endpoint: HttpUrl | None = None

    @field_validator("endpoint", mode="wrap")
    @classmethod
    def _validate_endpoint_parts(
        cls, value: object, handler: ValidatorFunctionWrapHandler
    ) -> HttpUrl | None:
        try:
            endpoint: HttpUrl | None = handler(value)
        except ValidationError:
            # Credentials, a query string or a fragment can each carry a secret, so a
            # value holding any of their markers is not repeated in the error.
            if any(marker in str(value) for marker in "@?#"):
                raise ValueError("the endpoint is not an HTTP URL") from None
            raise ValueError(f"the endpoint {value!r} is not an HTTP URL") from None
        if endpoint is None:
            return endpoint
        if endpoint.username is not None or endpoint.password is not None:
            raise ValueError(
                "the endpoint must not carry credentials; put them in OTEL_EXPORTER_OTLP_HEADERS"
            )
        if endpoint.query is not None:
            raise ValueError("the endpoint must not carry a query string")
        if endpoint.fragment is not None:
            raise ValueError("the endpoint must not carry a fragment")
        return endpoint

    @model_validator(mode="after")
    def _validate_endpoint_when_enabled(self) -> Self:
        if self.enabled and self.endpoint is None:
            raise ValueError("telemetry is enabled, but the endpoint is missing")
        return self

    def build_signal_url(self, signal: Literal["traces", "metrics", "logs"]) -> str:
        # An exporter given an explicit endpoint uses it exactly as given and appends
        # no path, so each signal's URL has to be built here. Plain concatenation is
        # wrong: pydantic turns "http://c:4318" into "http://c:4318/", so appending
        # "/v1/traces" would give "//v1/traces". urljoin is also wrong: it drops a
        # path prefix such as "/tenant/otlp" instead of keeping it.
        assert self.endpoint is not None, "a signal URL needs an endpoint; this config has none"
        url = self.endpoint
        port = f":{url.port}" if url.port is not None else ""
        path = (url.path or "").rstrip("/")
        return f"{url.scheme}://{url.host}{port}{path}/v1/{signal}"


class _DelegatingSpanProcessor(SpanProcessor):
    """Attached to the tracer provider exactly once per process: the SDK gives a
    provider no way to remove a processor, so a start after a stop swaps the delegate
    here instead of attaching a fresh processor that would keep receiving every span
    even once shut down."""

    def __init__(self) -> None:
        self._delegate: BatchSpanProcessor | None = None

    def set_delegate(self, processor: BatchSpanProcessor | None) -> None:
        self._delegate = processor

    # Each method reads the delegate once: a stop on another thread can clear it between
    # a check and a call.
    @override
    def on_start(self, span: Span, parent_context: Context | None = None) -> None:
        if (delegate := self._delegate) is not None:
            # BatchSpanProcessor's own signature narrows this to the SDK's Span, a
            # subtype of the API's Span this override's contract is declared with.
            delegate.on_start(span, parent_context)  # type: ignore[arg-type]

    @override
    def on_end(self, span: ReadableSpan) -> None:
        if (delegate := self._delegate) is not None:
            delegate.on_end(span)

    @override
    def force_flush(self, timeout_millis: int = 30000) -> bool:
        delegate = self._delegate
        return True if delegate is None else delegate.force_flush(timeout_millis)

    @override
    def shutdown(self) -> None:
        if (delegate := self._delegate) is not None:
            delegate.shutdown()  # type: ignore[no-untyped-call]

    def stop_exporting(self) -> None:
        try:
            self.force_flush()
            self.shutdown()
        finally:
            self.set_delegate(None)


class _DelegatingLogRecordProcessor(LogRecordProcessor):
    """The log processor's counterpart to `_DelegatingSpanProcessor`, for the same
    reason: `LoggerProvider.add_log_record_processor` has no remove."""

    def __init__(self) -> None:
        self._delegate: BatchLogRecordProcessor | None = None

    def set_delegate(self, processor: BatchLogRecordProcessor | None) -> None:
        self._delegate = processor

    @override
    def on_emit(self, log_record: ReadWriteLogRecord) -> None:
        if (delegate := self._delegate) is not None:
            delegate.on_emit(log_record)

    @override
    def force_flush(self, timeout_millis: int = 30000) -> bool:
        delegate = self._delegate
        return True if delegate is None else delegate.force_flush(timeout_millis)

    @override
    def shutdown(self) -> None:
        if (delegate := self._delegate) is not None:
            delegate.shutdown()  # type: ignore[no-untyped-call]

    def stop_exporting(self) -> None:
        try:
            self.force_flush()
            self.shutdown()
        finally:
            self.set_delegate(None)


class _DelegatingMetricExporter(MetricExporter):
    """The one metric reader is built with the provider and kept for the life of the
    process, and each start swaps the exporter it reports through. A reader added later
    with `add_metric_reader` would not be flushed: `MeterProvider.force_flush` flushes
    only the readers passed to its constructor (checked against SDK 1.44.0)."""

    def __init__(self, preferences_from: OTLPMetricExporter) -> None:
        # The reader reads its temporality and aggregation once, from this exporter,
        # when it is built. So they are copied from the OTLP exporter, which reads the
        # OTEL_EXPORTER_OTLP_METRICS_* variables; left out, every instrument reports
        # cumulative whatever those variables say (checked against SDK 1.44.0).
        super().__init__(
            preferred_temporality=preferences_from._preferred_temporality,
            preferred_aggregation=preferences_from._preferred_aggregation,
        )
        self._delegate: OTLPMetricExporter | None = None

    def set_delegate(self, exporter: OTLPMetricExporter | None) -> None:
        self._delegate = exporter

    @override
    def export(
        self, metrics_data: MetricsData, timeout_millis: float = 10000, **kwargs: Any
    ) -> MetricExportResult:
        delegate = self._delegate
        if delegate is None:
            return MetricExportResult.SUCCESS
        return delegate.export(metrics_data, timeout_millis=timeout_millis, **kwargs)

    @override
    def force_flush(self, timeout_millis: float = 10000) -> bool:
        delegate = self._delegate
        return True if delegate is None else delegate.force_flush(timeout_millis)

    @override
    def shutdown(self, timeout_millis: float = 30000, **kwargs: Any) -> None:
        if (delegate := self._delegate) is not None:
            delegate.shutdown(timeout_millis=timeout_millis, **kwargs)

    def stop_exporting(self) -> None:
        try:
            self.shutdown()
        finally:
            self.set_delegate(None)


_SEVERITY_BY_LEVEL = (
    (logging.CRITICAL, SeverityNumber.FATAL),
    (logging.ERROR, SeverityNumber.ERROR),
    (logging.WARNING, SeverityNumber.WARN),
    (logging.INFO, SeverityNumber.INFO),
    (logging.DEBUG, SeverityNumber.DEBUG),
)


class _LogExportHandler(logging.Handler):
    """Emits each record through ``provider``, with the ids of ``set_log_context`` as
    ``request.id``, ``run.id`` and ``job.id``. A record forwarded from a solve process
    brings the ids it was made under as ``log_context``, and keeps them."""

    def __init__(self, provider: LoggerProvider) -> None:
        super().__init__()
        self._provider = provider

    @override
    def emit(self, record: logging.LogRecord) -> None:
        try:
            self._provider.get_logger(record.name).emit(_build_log_record(record))
        except Exception:
            self.handleError(record)


def _build_log_record(record: logging.LogRecord) -> LogRecord:
    ids: dict[str, str] | None = getattr(record, "log_context", None)
    if ids is None:
        ids = build_log_context()
    return LogRecord(
        timestamp=int(record.created * 1e9),
        severity_text=record.levelname,
        severity_number=next(
            (number for level, number in _SEVERITY_BY_LEVEL if record.levelno >= level),
            SeverityNumber.TRACE,
        ),
        body=record.getMessage(),
        attributes={f"{name}.id": value for name, value in ids.items()},
        exception=record.exc_info[1] if record.exc_info else None,
    )


@dataclass(frozen=True)
class _ExportPipeline:
    spans: BatchSpanProcessor
    logs: BatchLogRecordProcessor
    metrics: OTLPMetricExporter

    @classmethod
    def build(cls, config: TelemetryConfig) -> Self:
        # A batch processor starts a worker thread when built, so ExitStack shuts down
        # each component already built if a later one fails.
        with ExitStack() as rollback:
            spans = BatchSpanProcessor(OTLPSpanExporter(endpoint=config.build_signal_url("traces")))
            rollback.callback(spans.shutdown)

            logs = BatchLogRecordProcessor(
                OTLPLogExporter(endpoint=config.build_signal_url("logs"))
            )
            rollback.callback(logs.shutdown)

            metrics_exporter = OTLPMetricExporter(endpoint=config.build_signal_url("metrics"))
            rollback.callback(metrics_exporter.shutdown)

            rollback.pop_all()
            return cls(spans=spans, logs=logs, metrics=metrics_exporter)

    def shutdown(self) -> None:
        self.spans.shutdown()  # type: ignore[no-untyped-call]
        self.logs.shutdown()  # type: ignore[no-untyped-call]
        self.metrics.shutdown()


@dataclass(frozen=True)
class _Providers:
    tracer: TracerProvider
    logger: LoggerProvider
    meter: MeterProvider
    span_delegate: _DelegatingSpanProcessor
    log_delegate: _DelegatingLogRecordProcessor
    metric_delegate: _DelegatingMetricExporter
    metric_reader: PeriodicExportingMetricReader
    log_handler: _LogExportHandler

    @classmethod
    def build(cls, metric_exporter: OTLPMetricExporter) -> Self:
        resource = _build_resource()
        tracer = TracerProvider(resource=resource)
        logger = LoggerProvider(resource=resource)
        span_delegate = _DelegatingSpanProcessor()
        log_delegate = _DelegatingLogRecordProcessor()
        metric_delegate = _DelegatingMetricExporter(preferences_from=metric_exporter)

        # The reader starts a worker thread when built. It lives for the process once the
        # providers are set, but must be stopped if building the meter provider fails.
        with ExitStack() as rollback:
            metric_reader = PeriodicExportingMetricReader(metric_delegate)
            rollback.callback(metric_reader.shutdown)
            meter = MeterProvider(resource=resource, metric_readers=[metric_reader])
            tracer.add_span_processor(span_delegate)
            logger.add_log_record_processor(log_delegate)
            rollback.pop_all()

        return cls(
            tracer=tracer,
            logger=logger,
            meter=meter,
            span_delegate=span_delegate,
            log_delegate=log_delegate,
            metric_delegate=metric_delegate,
            metric_reader=metric_reader,
            log_handler=_LogExportHandler(logger),
        )

    def set_as_global(self) -> None:
        trace.set_tracer_provider(self.tracer)
        set_logger_provider(self.logger)
        metrics.set_meter_provider(self.meter)

    def start_exporting(self, pipeline: _ExportPipeline) -> None:
        self.span_delegate.set_delegate(pipeline.spans)
        self.log_delegate.set_delegate(pipeline.logs)
        self.metric_delegate.set_delegate(pipeline.metrics)
        configure_log_export(self.log_handler)

    def stop_exporting(self) -> None:
        # Each signal stops even when an earlier one raises, so a failure in one never
        # leaves the others exporting; the first error is raised once all have stopped.
        errors: list[Exception] = []
        for stop in (
            functools.partial(configure_log_export, None),
            self.span_delegate.stop_exporting,
            self.log_delegate.stop_exporting,
            self._stop_exporting_metrics,
        ):
            try:
                stop()
            except Exception as error:
                errors.append(error)
        if errors:
            raise errors[0]

    def _stop_exporting_metrics(self) -> None:
        try:
            # Collect metrics before detaching and shutting down their exporter.
            self.metric_reader.force_flush()
        finally:
            self.metric_delegate.stop_exporting()


@dataclass
class _State:
    active_config: TelemetryConfig | None = None
    providers: _Providers | None = None


_state = _State()
logger = logging.getLogger(__name__)
_lock = threading.Lock()


def _build_resource() -> Resource:
    return Resource.create(
        {
            "service.name": APP_NAME,
            "service.version": get_release().version,
        }
    )


def _validate_provider_not_foreign(
    current: object, ours: object | None, proxy_type_name: str
) -> None:
    if current is ours or type(current).__name__ == proxy_type_name:
        return
    raise TelemetryProviderAlreadySetError(
        f"telemetry cannot start: a {type(current).__name__} is already installed by "
        "another component"
    )


def _validate_no_foreign_provider() -> None:
    providers = _state.providers
    _validate_provider_not_foreign(
        trace.get_tracer_provider(), providers.tracer if providers else None, _PROXY_TRACER_PROVIDER
    )
    _validate_provider_not_foreign(
        metrics.get_meter_provider(), providers.meter if providers else None, _PROXY_METER_PROVIDER
    )
    _validate_provider_not_foreign(
        get_logger_provider(), providers.logger if providers else None, _PROXY_LOGGER_PROVIDER
    )


def start_telemetry(config: TelemetryConfig) -> None:
    with _lock:
        if _state.active_config is not None:
            if config == _state.active_config:
                return
            raise TelemetryConfigConflictError(
                f"telemetry cannot start with a different configuration: already started "
                f"with endpoint {_state.active_config.endpoint!r}"
            )
        if not config.enabled:
            return
        _validate_no_foreign_provider()

        # Build every fallible component before installing a global provider. OTel
        # globals cannot be reset, so a failed first start must leave them untouched.
        pipeline = _ExportPipeline.build(config)
        try:
            providers = _state.providers or _Providers.build(pipeline.metrics)
        except Exception:
            pipeline.shutdown()
            raise

        if _state.providers is None:
            providers.set_as_global()
            _state.providers = providers

        providers.start_exporting(pipeline)
        _state.active_config = config


def stop_telemetry() -> None:
    with _lock:
        if _state.active_config is None:
            return

        assert _state.providers is not None
        try:
            _state.providers.stop_exporting()
        finally:
            _state.active_config = None


def log_telemetry_state(config: TelemetryConfig) -> None:
    if not config.enabled:
        logger.info("telemetry is off")
    # The SDK's own test for the variable, so the line says what the SDK does.
    elif os.environ.get("OTEL_SDK_DISABLED", "").lower().strip() == "true":
        logger.info("telemetry is off: OTEL_SDK_DISABLED is set")
    else:
        logger.info("telemetry exports to %s", config.endpoint)
