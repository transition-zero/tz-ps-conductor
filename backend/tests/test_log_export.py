from __future__ import annotations

import json
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

_CHILD = Path(__file__).resolve().parent / "support" / "telemetry_child.py"
_CONFIGURED_HANDLERS = ["StreamHandler", "TimedRotatingFileHandler"]


def _run_child(work_directory: Path, telemetry: dict[str, object]) -> dict[str, Any]:
    manifest = {
        "config": {
            "storage": {"root_path": str(work_directory / "storage")},
            "telemetry": telemetry,
        },
        "foreign_providers": [],
        # Only the logs go to an in-memory exporter; the other signals' exports to the
        # unlistened endpoint retry until this, in seconds.
        "env": {"OTEL_EXPORTER_OTLP_TIMEOUT": "1"},
        "log_export": True,
    }
    manifest_path = work_directory / "manifest.json"
    result_path = work_directory / "result.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, str(_CHILD), str(manifest_path), str(result_path)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result_path.exists(), completed.stderr
    result: dict[str, Any] = json.loads(result_path.read_text(encoding="utf-8"))
    return result


@pytest.fixture(scope="module")
def exported_while_on(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as unlistened:
        unlistened.bind(("localhost", 0))
        return _run_child(
            tmp_path_factory.mktemp("log-export-on"),
            {"enabled": True, "endpoint": f"http://localhost:{unlistened.getsockname()[1]}"},
        )


@pytest.fixture(scope="module")
def exported_while_off(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    return _run_child(tmp_path_factory.mktemp("log-export-off"), {"enabled": False})


def _find_exported(result: dict[str, Any], body: str) -> list[dict[str, Any]]:
    return [record for record in result["exported"] if body in str(record["body"])]


@pytest.mark.slow
def test_an_info_inside_a_request_is_exported_once_with_its_request_id(
    exported_while_on: dict[str, Any],
) -> None:
    request_id = exported_while_on["instance"].removeprefix("urn:uuid:")

    (record,) = _find_exported(exported_while_on, "404 project-not-found")

    assert (record["severity_text"], record["severity_number"]) == ("INFO", 9)
    assert record["attributes"]["request.id"] == request_id


@pytest.mark.slow
def test_a_solve_attempt_record_is_exported_with_its_run_and_job_ids(
    exported_while_on: dict[str, Any],
) -> None:
    (record,) = _find_exported(exported_while_on, "a solve attempt's line")

    assert record["body"] == "a solve attempt's line"
    assert record["attributes"] == {"run.id": "run-1121", "job.id": "job-1121"}


@pytest.mark.slow
def test_a_record_forwarded_from_the_solve_process_is_exported_with_its_own_run_and_job_ids(
    exported_while_on: dict[str, Any],
) -> None:
    (record,) = _find_exported(exported_while_on, "a forwarded line")

    assert (record["body"], record["severity_text"]) == ("a forwarded line", "INFO")
    assert record["attributes"] == {"run.id": "run-1121", "job.id": "job-1121"}


@pytest.mark.slow
def test_an_exception_record_is_exported_with_the_exception_type_and_stack_trace(
    exported_while_on: dict[str, Any],
) -> None:
    (record,) = _find_exported(exported_while_on, "an exception's line")

    attributes = record["attributes"]
    assert (record["body"], record["severity_text"]) == ("an exception's line", "ERROR")
    assert (attributes["exception.type"], attributes["exception.message"]) == (
        "ValueError",
        "an exception's message",
    )
    assert 'raise ValueError("an exception\'s message")' in attributes["exception.stacktrace"]


@pytest.mark.slow
def test_while_telemetry_runs_each_configured_logger_also_holds_the_export_handler(
    exported_while_on: dict[str, Any],
) -> None:
    handlers = exported_while_on["handlers_while_running"]

    assert handlers == {
        name: [*_CONFIGURED_HANDLERS, "_LogExportHandler"]
        for name in ("tz_ps_conductor", "tz_ps_runner", "uvicorn", "pypsa")
    }


@pytest.mark.slow
def test_after_telemetry_stops_a_record_is_not_exported_and_the_handler_is_detached(
    exported_while_on: dict[str, Any],
) -> None:
    assert _find_exported(exported_while_on, "a line after the stop") == []
    assert set(map(tuple, exported_while_on["handlers_after_stop"].values())) == {
        tuple(_CONFIGURED_HANDLERS)
    }


@pytest.mark.slow
def test_with_telemetry_off_nothing_is_exported_and_the_loggers_hold_only_the_console_and_file(
    exported_while_off: dict[str, Any],
) -> None:
    assert exported_while_off["exporter_built"] is False
    assert set(map(tuple, exported_while_off["handlers_while_running"].values())) == {
        tuple(_CONFIGURED_HANDLERS)
    }
