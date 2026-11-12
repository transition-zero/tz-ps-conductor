"""The API process never imports a framework's own library, even while it serves an export:
the format's writer runs in the export process."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_composer.dependencies import ENV_VAR

_BACKEND = Path(__file__).parent.parent
_CHILD = "tests.support.export_api_child"
_FIXTURE = Path(__file__).parent / "fixtures" / "example_3.nc"

pytestmark = pytest.mark.slow


def test_an_export_through_the_api_imports_no_framework_library_in_the_api_process(
    tmp_path: Path,
) -> None:
    # Arrange
    environment = {**os.environ, ENV_VAR: json.dumps({"storage": {"root_path": str(tmp_path)}})}

    # Act
    finished = subprocess.run(
        [sys.executable, "-m", _CHILD, str(_FIXTURE)],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
        check=False,
        env=environment,
        timeout=TIMEOUT_SECONDS,
    )

    # Assert
    assert finished.returncode == 0, finished.stderr
    reported = json.loads(finished.stdout.strip().splitlines()[-1])
    assert reported["file_bytes"] > 0
    assert reported["imported"] == []
