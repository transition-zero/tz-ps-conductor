"""A stand-in OTLP/HTTP collector. It runs in a background thread so a scenario
can start it before the service under test, and records what each export
request carried rather than answering scripted data - the point is to prove
that a real signal, sent over the wire, reached a real path.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from opentelemetry.proto.collector.logs.v1.logs_service_pb2 import (
    ExportLogsServiceRequest,
    ExportLogsServiceResponse,
)
from opentelemetry.proto.collector.metrics.v1.metrics_service_pb2 import (
    ExportMetricsServiceRequest,
    ExportMetricsServiceResponse,
)
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (
    ExportTraceServiceRequest,
    ExportTraceServiceResponse,
)
from opentelemetry.proto.common.v1.common_pb2 import AnyValue, KeyValue
from opentelemetry.proto.metrics.v1.metrics_pb2 import Metric, NumberDataPoint


def _attribute_value(value: AnyValue) -> object:
    kind = value.WhichOneof("value")
    return getattr(value, kind) if kind is not None else None


def _resource_attributes(attributes: list[KeyValue]) -> dict[str, object]:
    return {entry.key: _attribute_value(entry.value) for entry in attributes}


def _data_points(metric: Metric) -> list[NumberDataPoint]:
    kind = metric.WhichOneof("data")
    points: list[NumberDataPoint] = getattr(metric, kind).data_points if kind is not None else []
    return points


def _point_value(point: NumberDataPoint) -> float:
    kind = point.WhichOneof("value")
    value: float = getattr(point, kind) if kind is not None else 0.0
    return value


@dataclass(frozen=True)
class _ReceivedSignal:
    path: str
    resource_attributes: dict[str, object]


@dataclass(frozen=True)
class ReceivedSpan(_ReceivedSignal):
    name: str


@dataclass(frozen=True)
class ReceivedDataPoint(_ReceivedSignal):
    metric_name: str
    value: float


@dataclass(frozen=True)
class ReceivedLogRecord(_ReceivedSignal):
    body: str


class OtlpReceiver:
    def __init__(self, port: int = 0) -> None:
        self._lock = threading.Lock()
        self.spans: list[ReceivedSpan] = []
        self.data_points: list[ReceivedDataPoint] = []
        self.log_records: list[ReceivedLogRecord] = []
        self._server = ThreadingHTTPServer(("localhost", port), _build_handler(self))
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def endpoint(self) -> str:
        return f"http://localhost:{self.port}"

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join()

    def has_received_nothing(self) -> bool:
        with self._lock:
            return not (self.spans or self.data_points or self.log_records)

    def record_trace(self, path: str, request: ExportTraceServiceRequest) -> None:
        with self._lock:
            for resource_spans in request.resource_spans:
                attributes = _resource_attributes(resource_spans.resource.attributes)
                for scope_spans in resource_spans.scope_spans:
                    for span in scope_spans.spans:
                        self.spans.append(
                            ReceivedSpan(path=path, resource_attributes=attributes, name=span.name)
                        )

    def record_metrics(self, path: str, request: ExportMetricsServiceRequest) -> None:
        with self._lock:
            for resource_metrics in request.resource_metrics:
                attributes = _resource_attributes(resource_metrics.resource.attributes)
                for scope_metrics in resource_metrics.scope_metrics:
                    for metric in scope_metrics.metrics:
                        for point in _data_points(metric):
                            self.data_points.append(
                                ReceivedDataPoint(
                                    path=path,
                                    resource_attributes=attributes,
                                    metric_name=metric.name,
                                    value=_point_value(point),
                                )
                            )

    def record_logs(self, path: str, request: ExportLogsServiceRequest) -> None:
        with self._lock:
            for resource_logs in request.resource_logs:
                attributes = _resource_attributes(resource_logs.resource.attributes)
                for scope_logs in resource_logs.scope_logs:
                    for record in scope_logs.log_records:
                        body = _attribute_value(record.body)
                        self.log_records.append(
                            ReceivedLogRecord(
                                path=path, resource_attributes=attributes, body=str(body)
                            )
                        )


def _build_handler(receiver: OtlpReceiver) -> type[BaseHTTPRequestHandler]:
    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass  # BaseHTTPRequestHandler otherwise writes one line per request to stderr.

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            path = self.path
            if path.endswith("/v1/traces"):
                receiver.record_trace(path, ExportTraceServiceRequest.FromString(body))
                payload = ExportTraceServiceResponse().SerializeToString()
            elif path.endswith("/v1/metrics"):
                receiver.record_metrics(path, ExportMetricsServiceRequest.FromString(body))
                payload = ExportMetricsServiceResponse().SerializeToString()
            elif path.endswith("/v1/logs"):
                receiver.record_logs(path, ExportLogsServiceRequest.FromString(body))
                payload = ExportLogsServiceResponse().SerializeToString()
            else:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-protobuf")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    return _Handler
