import subprocess
import sys

import pytest
from tz_ps_testing.child_pytest import build_child_pytest_environment
from tz_ps_testing.paths import BACKEND

from tests.acceptance.drivers.factory import PROTOCOL_VARIABLE

_PROBE = "tests/acceptance/support/probes/protocol_probe.py"


def _run_probe(protocol: str) -> list[str]:
    result = subprocess.run(
        [sys.executable, "-m", "pytest", _PROBE, "-rs", "-p", "no:cacheprovider"],
        cwd=BACKEND,
        env=build_child_pytest_environment(**{PROTOCOL_VARIABLE: protocol}),
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == pytest.ExitCode.OK, result.stdout + result.stderr
    assert "1 passed, 1 skipped" in result.stdout, result.stdout
    return [line for line in result.stdout.splitlines() if line.startswith("SKIPPED")]


@pytest.mark.slow
def test_a_python_only_scenario_is_skipped_under_http_with_the_reason() -> None:
    # Act
    skipped = _run_probe("http")

    # Assert
    assert len(skipped) == 1
    assert skipped[0].endswith(": python only")


@pytest.mark.slow
def test_an_http_only_scenario_is_skipped_under_python_with_the_reason() -> None:
    # Act
    skipped = _run_probe("python")

    # Assert
    assert len(skipped) == 1
    assert skipped[0].endswith(": http only")
