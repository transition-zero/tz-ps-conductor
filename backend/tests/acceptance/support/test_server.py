import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx2
import pytest
from tz_ps_testing.paths import BACKEND

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.support.probes.server_probe import OUTPUT_VARIABLE
from tests.acceptance.support.server import (
    _Output,
    _parse_listening_url,
    _stop,
    build_server_client,
)
from tests.support import waits

_PROBE = "tests/acceptance/support/probes/server_probe.py"
_ROUTES = "libs/tz_ps_http/src/tz_ps_http/routes.py"
_MARKER_LINE = "the marker line"
_LINE_WITHOUT_A_NEWLINE = "the line the probe never ends"
_PROBE_THAT_NEVER_STOPS = (
    f"import time; print({_MARKER_LINE!r}, flush=True); "
    f"print({_LINE_WITHOUT_A_NEWLINE!r}, end='', flush=True); time.sleep(600)"
)


def _run_probe(output: Path, *arguments: str) -> list[dict[str, Any]]:
    """Runs the probe's two scenarios in a pytest of their own, with its coverage data
    under `output`, so it never touches the data of a run that measures this one. The probe
    leaves out `PYTEST_ADDOPTS`, whose `-n` would spread one worker's scenarios over several."""
    inherited = {name: value for name, value in os.environ.items() if name != "PYTEST_ADDOPTS"}
    result = subprocess.run(
        [sys.executable, "-m", "pytest", _PROBE, "-p", "no:cacheprovider", *arguments],
        cwd=BACKEND,
        env={
            **inherited,
            OUTPUT_VARIABLE: str(output),
            "COVERAGE_FILE": str(output / ".coverage"),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == pytest.ExitCode.OK, result.stdout + result.stderr
    return [
        json.loads((output / f"{scenario}.json").read_text(encoding="utf-8"))
        for scenario in ("first", "second")
    ]


@pytest.mark.slow
def test_two_workers_run_two_servers_whose_coverage_is_combined(tmp_path: Path) -> None:
    # Arrange
    report = tmp_path / "coverage.json"

    # Act
    records = _run_probe(tmp_path, "-n", "2", "--cov", f"--cov-report=json:{report}")

    # Assert
    assert records[0]["pid"] != records[1]["pid"]
    # coverage keys each file by its path in the OS's form, with backslashes on Windows.
    files = {
        Path(name).as_posix(): data
        for name, data in json.loads(report.read_text(encoding="utf-8"))["files"].items()
    }
    routes = files[_ROUTES]["functions"]
    assert routes["list_projects"]["executed_lines"]
    assert routes["list_frameworks"]["executed_lines"]


@pytest.mark.slow
def test_two_scenarios_on_two_workers_alias_one_name_differently(tmp_path: Path) -> None:
    # Act
    first, second = _run_probe(tmp_path, "-n", "2")

    # Assert
    assert first["alias"] != second["alias"]
    assert first["alias"] == first["alias_again"]
    assert second["alias"] == second["alias_again"]


@pytest.mark.slow
def test_the_worker_server_keeps_its_warehouse_in_postgresql_under_the_option(
    tmp_path: Path,
) -> None:
    # Act
    records = _run_probe(tmp_path, "--versioned-warehouse=postgresql")

    # Assert
    assert [record["warehouse_kind"] for record in records] == ["POSTGRESQL", "POSTGRESQL"]
    assert records[0]["pid"] == records[1]["pid"]


@pytest.mark.http_only
@pytest.mark.own_server
def test_an_own_server_scenario_reaches_only_the_server_it_starts(
    dsl: Dsl, request: pytest.FixtureRequest, tmp_path: Path
) -> None:
    # Arrange
    with pytest.raises(RuntimeError):
        _ = dsl.drivers

    # Act
    dsl.start_own_server({"root_path": str(tmp_path / "warehouse"), "warehouse_kind": "GIT"})

    # Assert
    url = dsl.drivers.network.base_url  # type: ignore[attr-defined]
    with build_server_client(url) as client:
        assert client.get("api/projects").status_code == httpx2.codes.OK
    assert "conductor_server" not in request.fixturenames


@pytest.mark.parametrize("line", ['{"event": "listening"}', '{"event": "listening", "url": null}'])
def test_a_listening_event_without_a_url_names_no_url(line: str) -> None:
    # Act
    found = _parse_listening_url(line)

    # Assert
    assert found is None


@pytest.fixture
def probe_that_never_stops() -> Iterator[subprocess.Popen[str]]:
    process = subprocess.Popen(
        [sys.executable, "-c", _PROBE_THAT_NEVER_STOPS],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        yield process
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


@pytest.mark.slow
def test_a_stop_timeout_carries_the_servers_output(
    probe_that_never_stops: subprocess.Popen[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    assert probe_that_never_stops.stdout is not None
    output = _Output(probe_that_never_stops.stdout)
    waits.wait_until(
        lambda: _MARKER_LINE in output.text or probe_that_never_stops.poll() is not None,
        "the probe to print its line",
    )
    assert _MARKER_LINE in output.text, f"the probe exited with {probe_that_never_stops.returncode}"
    monkeypatch.setattr(waits, "TIMEOUT_SECONDS", 1.0)

    # Act
    with pytest.raises(AssertionError, match="serve to stop did not hold") as raised:
        _stop(probe_that_never_stops, output)

    # Assert
    notes = "".join(getattr(raised.value, "__notes__", []))
    assert _MARKER_LINE in notes
    assert _LINE_WITHOUT_A_NEWLINE in notes
    assert probe_that_never_stops.poll() is not None
