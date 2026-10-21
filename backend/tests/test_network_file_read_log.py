from __future__ import annotations

import json
import uuid
from pathlib import Path

import pypsa
import pytest
import tz_ps_sienna  # noqa: F401  (registers the framework)
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_ports import NetworkLoadError

from tests.steps.network_file_uploads import read_upload
from tests.support.sienna_files import read_c_sys5
from tz_ps_composer import Network
from tz_ps_composer.logging_config import FileLoggingConfig, LoggingConfig, configure_logging

FIXTURES = Path(__file__).parent / "fixtures"
_NETWORK_LOGGER_PREFIX = " INFO tz_ps_composer.network "


def _configure_a_log_file_at_info(directory: Path) -> Path:
    # INFO is enabled through configure_logging, never caplog's level, which would replace
    # the configuration the line is logged under.
    log_file = directory / "composer.log"
    configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_file), level="INFO")))
    return log_file


def _read_network_lines(log_file: Path) -> list[str]:
    if not log_file.exists():
        return []
    return [
        line.partition(_NETWORK_LOGGER_PREFIX)[2]
        for line in log_file.read_text(encoding="utf-8").splitlines()
        if _NETWORK_LOGGER_PREFIX in line
    ]


def _write_upload(directory: Path, file_name: str) -> Path:
    path = directory / file_name
    path.write_bytes(read_upload(file_name))
    return path


def test_reading_a_file_logs_one_line_with_what_it_produced(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)

    # Act
    network = Network.load_network_file("pypsa", FIXTURES / "example_3.nc")

    # Assert
    assert _read_network_lines(log_file) == [
        f"network file 'example_3.nc' read and translated by framework 'pypsa' into network "
        f"{network.name!r}: 5 components, 8760 timesteps, 1 series, 0 warnings, "
        "0 of them about refused values"
    ]


def test_a_skipped_row_that_lost_data_counts_as_a_warning_not_a_refused_value(
    tmp_path: Path,
) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)
    path = _write_upload(tmp_path, "unnamed-row.nc")

    # Act
    Network.load_network_file("pypsa", path)

    # Assert
    [line] = _read_network_lines(log_file)
    assert line.endswith(", 1 warnings, 0 of them about refused values")


def test_a_refused_series_counts_as_a_warning_about_a_refused_value(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)
    path = _write_upload(tmp_path, "text-in-a-series.nc")

    # Act
    Network.load_network_file("pypsa", path)

    # Assert
    [line] = _read_network_lines(log_file)
    assert line.endswith(", 1 warnings, 1 of them about refused values")


def test_a_given_file_name_is_the_one_the_line_shows(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)

    # Act
    Network.load_network_file(
        "pypsa", FIXTURES / "example_3.nc", file_name="C:\\Users\\ana\\uploads\\iberia.nc"
    )

    # Assert
    [line] = _read_network_lines(log_file)
    assert line.startswith("network file 'iberia.nc' read")
    assert "example_3.nc" not in line


def test_a_sienna_import_with_a_series_file_logs_the_uploaded_document(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)
    written = read_c_sys5().write(tmp_path / "written")
    series_name = json.loads(written.read_text(encoding="utf-8"))["time_series_storage_file"]
    staged_document = written.rename(tmp_path / f"{uuid.uuid4().hex}.nc")
    staged_series = (written.parent / series_name).rename(tmp_path / f"{uuid.uuid4().hex}.nc")

    # Act
    network = Network.load_uploaded_network_file(
        "Sienna",
        staged_document,
        series_file=staged_series,
        series_file_name=series_name,
        name="c-sys5",
        file_name="c_sys5.json",
    )

    # Assert
    [line] = _read_network_lines(log_file)
    assert line == (
        f"network file 'c_sys5.json' read and translated by framework 'sienna' into network "
        f"{network.name!r}: 25 components, 48 timesteps, 3 series, 0 warnings, "
        "0 of them about refused values"
    )
    assert staged_document.stem not in line
    assert staged_series.stem not in line


def test_an_in_memory_import_logs_no_line(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)
    source = pypsa.Network(name="in-memory")
    source.add("Bus", "b0")

    # Act
    Network.import_network("pypsa", source)

    # Assert
    assert _read_network_lines(log_file) == []


def test_a_failed_read_writes_no_line(tmp_path: Path) -> None:
    # Arrange
    log_file = _configure_a_log_file_at_info(tmp_path)
    path = _write_upload(tmp_path, "garbage.nc")

    # Act
    with pytest.raises(NetworkLoadError):
        Network.load_network_file("pypsa", path)

    # Assert
    assert _read_network_lines(log_file) == []
