"""Child process for the five scenarios that need a process with no backend-owned
OpenTelemetry provider: an unconfigured process, or one where another component set a
provider first. OpenTelemetry lets each global provider be set only once per process,
and the test process keeps whatever an earlier enabled scenario set, so only a fresh
process can show either starting state (see backend/CLAUDE.md's Tests convention).

Run: python telemetry_child.py <manifest.json> <result.json>

The manifest names the config this process should see, which signals (if any) another
component already claimed, and any extra environment variables. The result records
what happened, so the parent process can assert on it without sharing any live state.
"""

from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

from opentelemetry import metrics, trace
from opentelemetry._logs import LogRecord, get_logger, get_logger_provider, set_logger_provider
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider

from tz_ps_composer.telemetry import TelemetryConfig

# Named by the SDK itself when it builds each processor's or reader's thread
# (checked against opentelemetry-sdk 1.44.0).
_EXPORT_THREAD_NAMES = frozenset(
    {
        "OtelBatchSpanRecordProcessor",
        "OtelBatchLogRecordProcessor",
        "OtelPeriodicExportingMetricReader",
    }
)


def _set_foreign_provider(signal: str) -> None:
    resource = Resource.create({"service.name": f"foreign-{signal}"})
    if signal == "tracer":
        trace.set_tracer_provider(TracerProvider(resource=resource))
    elif signal == "meter":
        metrics.set_meter_provider(MeterProvider(resource=resource))
    elif signal == "logger":
        set_logger_provider(LoggerProvider(resource=resource))
    else:
        raise ValueError(f"unknown signal {signal!r}")


def _resource_attributes(provider: object) -> dict[str, object] | None:
    resource = getattr(provider, "resource", None)
    return dict(resource.attributes) if resource is not None else None


def _export_threads_running() -> bool:
    return any(t.name in _EXPORT_THREAD_NAMES for t in threading.enumerate())


def main(manifest_path: Path, result_path: Path) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    telemetry_section = manifest["config"].get("telemetry")
    if telemetry_section is not None:
        # Fails fast on a harness bug, using the same model the real process validates
        # its config against.
        TelemetryConfig.model_validate(telemetry_section)
    os.environ["TZ_PS_COMPOSER_CONFIG"] = json.dumps(manifest["config"])
    for key, value in manifest["env"].items():
        os.environ[key] = value
    for signal in manifest["foreign_providers"]:
        _set_foreign_provider(signal)

    # Imported only once the environment above is set, matching how the real process
    # reads its configuration and any OTEL_* tuning variable at startup.
    from fastapi.testclient import TestClient
    from tz_ps_http.app import build_app

    result: dict[str, Any] = {}
    try:
        with TestClient(build_app()) as client:
            result["started"] = True
            tracer = trace.get_tracer("telemetry_child")
            with tracer.start_as_current_span("child-check") as span:
                result["span_is_recording"] = span.is_recording()
            metrics.get_meter("telemetry_child").create_counter("child.check").add(1)
            get_logger("telemetry_child").emit(LogRecord(body="child-check"))
            response = client.get("/component-types")
            result["status_code"] = response.status_code
            result["response_body"] = response.json()
    except Exception as exc:  # the parent asserts on this message
        result["started"] = False
        result["error"] = str(exc)
    finally:
        result["final_tracer_provider_type"] = type(trace.get_tracer_provider()).__name__
        result["final_meter_provider_type"] = type(metrics.get_meter_provider()).__name__
        result["final_logger_provider_type"] = type(get_logger_provider()).__name__
        result["tracer_provider_resource"] = _resource_attributes(trace.get_tracer_provider())
        result["export_threads_running"] = _export_threads_running()

    result_path.write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
