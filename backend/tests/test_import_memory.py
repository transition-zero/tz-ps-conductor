"""A child process writes the PyPSA files, so their generation does not count. Each import
runs in a child process of its own, from the file to the stored version."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest
from tz_ps_testing.rss_growth import (
    RssGrowth,
    calculate_growth_for_each_added_value,
    parse_rss_growth,
)

from tests.support.import_memory_child import TIMESTEP_COUNT
from tz_ps_conductor.dependencies import ENV_VAR

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "import_memory_child.py"

_WARM_UP_GENERATOR_COUNT = 2

SMALL_GENERATOR_COUNT = 115
"""1,007,400 values."""

LARGE_GENERATOR_COUNT = 1_142
"""10,003,920 values."""

_MEASURED_IMPORT_BYTES_FOR_EACH_ADDED_VALUE = 17.9
"""The highest of seven runs on Linux, one of them in CI, which measured 16.9 to 17.9 bytes.
The model's own copy is 8 of them. Before the model held arrays, it measured about 1,016."""

_IMPORT_BYTES_FOR_EACH_ADDED_VALUE = 24
"""Raise it only with a new measurement in ``_MEASURED_IMPORT_BYTES_FOR_EACH_ADDED_VALUE``."""

_MEASURED_MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE = 43.7
"""One run on one Apple Silicon Mac."""

_MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE = 56
"""Raise it only with a new measurement in ``_MEASURED_MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE``."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_CHILD_SECONDS = 600


@dataclass(frozen=True)
class _NetworkFiles:
    warm_up: Path
    small: Path
    large: Path


def _run_child(*arguments: str, environment: dict[str, str] | None = None) -> str:
    finished = subprocess.run(
        [sys.executable, str(_CHILD), *arguments],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
        env=environment,
    )
    assert finished.returncode == 0, finished.stderr
    return finished.stdout


def _write_network_files(directory: Path) -> _NetworkFiles:
    files = _NetworkFiles(directory / "warm_up.nc", directory / "small.nc", directory / "large.nc")
    _run_child(
        "write",
        *(str(files.warm_up), str(_WARM_UP_GENERATOR_COUNT)),
        *(str(files.small), str(SMALL_GENERATOR_COUNT)),
        *(str(files.large), str(LARGE_GENERATOR_COUNT)),
    )
    return files


def _measure_import(root: Path, warm_up: Path, measured: Path) -> RssGrowth:
    config = json.dumps({"storage": {"root_path": str(root)}})
    output = _run_child(
        "import", str(warm_up), str(measured), environment={**os.environ, ENV_VAR: config}
    )
    return parse_rss_growth(output)


def test_each_value_an_import_adds_holds_a_few_bytes(tmp_path: Path) -> None:
    # Arrange
    files = _write_network_files(tmp_path)

    # Act
    small = _measure_import(tmp_path / "small", files.warm_up, files.small)
    large = _measure_import(tmp_path / "large", files.warm_up, files.large)

    # Assert
    assert small.values_held == SMALL_GENERATOR_COUNT * TIMESTEP_COUNT
    assert large.values_held == LARGE_GENERATOR_COUNT * TIMESTEP_COUNT
    growth = calculate_growth_for_each_added_value("Project.import_network", small, large)
    assert growth.bytes <= _import_limit(), growth.description


def _import_limit() -> int:
    if sys.platform == "darwin":
        return _MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE
    return _IMPORT_BYTES_FOR_EACH_ADDED_VALUE


@pytest.mark.parametrize(
    ("measured", "limit"),
    [
        (_MEASURED_IMPORT_BYTES_FOR_EACH_ADDED_VALUE, _IMPORT_BYTES_FOR_EACH_ADDED_VALUE),
        (
            _MEASURED_MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE,
            _MACOS_IMPORT_BYTES_FOR_EACH_ADDED_VALUE,
        ),
    ],
    ids=["import", "macos-import"],
)
def test_one_more_python_float_for_each_value_would_fail(measured: float, limit: int) -> None:
    assert measured + _BYTES_PER_PYTHON_FLOAT > limit
