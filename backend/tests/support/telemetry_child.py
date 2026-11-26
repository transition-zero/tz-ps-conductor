"""Child process for the scenarios that need a process with no backend-owned
OpenTelemetry provider: an unconfigured process, or one where another component set a
provider first. OpenTelemetry lets each global provider be set only once per process,
and the test process keeps whatever an earlier enabled scenario set, so only a fresh
process can show either starting state (see backend/CLAUDE.md's Tests convention).

Run: python telemetry_child.py <manifest.json> <result.json>

The manifest names the config this process should see, which signals (if any) another
component already claimed, and any extra environment variables. The result records
what happened, so the parent process can assert on it without sharing any live state.
With ``"log_export": true`` the result is instead what ``_check_log_export`` answers.
"""

from __future__ import annotations

import functools
import json
import logging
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
_LOG_EXPORT_LOGGER_NAMES = ("tz_ps_composer", "tz_ps_runner", "uvicorn", "pypsa")
_FORWARDED_CONTEXT = {"run": "run-1121", "job": "job-1121"}
_POLL_SECONDS = 0.05
_GRACE_SECONDS = 2.0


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


class _UnsolvedSolver:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: Any) -> Any:
        raise AssertionError("the solve process solves once the solve is prepared")


def _list_handler_types() -> dict[str, list[str]]:
    return {
        name: [type(handler).__name__ for handler in logging.getLogger(name).handlers]
        for name in _LOG_EXPORT_LOGGER_NAMES
    }


def _build_handover(store: Any, name: str) -> Any:
    from tz_ps_models import ObjectKey
    from tz_ps_ports import NetworkHandover

    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _solve_in_a_solve_process(work_directory: Path) -> None:
    """Solves through the composer's own preparation, as the API does, with a stand-in that
    logs one line in the solve process under the request's run and job."""
    from tz_ps_datawarehouse import StorageConfig
    from tz_ps_ports import SolveRequest
    from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
    from tz_ps_testing import solve_process_stand_ins as stand_ins
    from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

    from tz_ps_composer import solve_process
    from tz_ps_composer.dependencies import get_config

    build = functools.partial(
        stand_ins.build_a_solve_that_logs,
        functools.partial(solve_process.build_prepared_solve, get_config(StorageConfig)),
        (),
        [("tz_ps_runner.log_export_check", logging.INFO, "a forwarded line")],
    )
    settings = SolveProcessSettings(
        build, work_directory, stand_ins.ROOMY_MEMORY_LIMIT_BYTES, _POLL_SECONDS, _GRACE_SECONDS
    )
    store = InMemoryObjectStore()
    request = SolveRequest(
        "run-1121",
        {},
        _build_handover(store, "input"),
        _build_handover(store, "output"),
        log_context=_FORWARDED_CONTEXT,
        method="optimize",
    )
    LocalProcessSolver(_UnsolvedSolver(), settings).solve(request)


def _check_log_export(work_directory: Path) -> dict[str, Any]:
    """Starts the service with the log exporter replaced by an in-memory one, logs through
    a request, a solve attempt and a solve process, and answers what was exported."""
    from fastapi.testclient import TestClient
    from opentelemetry.sdk._logs.export import InMemoryLogRecordExporter
    from tz_ps_http.app import build_app
    from tz_ps_ports import set_log_context

    import tz_ps_composer.telemetry as telemetry_module

    exporter = InMemoryLogRecordExporter()  # type: ignore[no-untyped-call]
    built: list[str] = []

    def _build_exporter(endpoint: str) -> InMemoryLogRecordExporter:
        built.append(endpoint)
        return exporter

    setattr(telemetry_module, "OTLPLogExporter", _build_exporter)  # noqa: B010
    check = logging.getLogger("tz_ps_composer.log_export_check")
    result: dict[str, Any] = {}
    with TestClient(build_app()) as client:
        result["instance"] = client.get("/api/projects/no-such-project").json()["instance"]
        with set_log_context(run="run-1121", job="job-1121"):
            logging.getLogger("tz_ps_runner.log_export_check").info("a solve attempt's line")
        with set_log_context(request="the-parents-request"):
            _solve_in_a_solve_process(work_directory / "solves")
        try:
            raise ValueError("an exception's message")
        except ValueError:
            check.exception("an exception's line")
        result["handlers_while_running"] = _list_handler_types()
    check.warning("a line after the stop")
    result["handlers_after_stop"] = _list_handler_types()
    result["exporter_built"] = bool(built)
    result["exported"] = [
        {
            "body": record.log_record.body,
            "severity_text": record.log_record.severity_text,
            "severity_number": record.log_record.severity_number.value
            if record.log_record.severity_number is not None
            else None,
            "attributes": dict(record.log_record.attributes or {}),
        }
        for record in exporter.get_finished_logs()
    ]
    return result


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
    if manifest.get("log_export"):
        result_path.write_text(json.dumps(_check_log_export(manifest_path.parent)), "utf-8")
        return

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
            response = client.get("/api/frameworks")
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
