from pathlib import Path
from typing import Any

import pandas as pd
import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from tz_ps_ports import NetworkLoadError

from tests.support.calliope_files import (
    NATIONAL_SCALE,
    SHIPPED_NATIONAL_SCALE,
    write_calliope_file,
)
from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network

_CALLIOPE = "Calliope"
_SNAPSHOTS = 120


def _load(directory: Path, file_name: str) -> Network:
    return Network.load_network_file(_CALLIOPE, write_calliope_file(directory, file_name))


def _normalise_to_12_figures(value: Any) -> Any:
    """The committed NetCDF was built when pandas read a CSV float to within one ulp, so a
    value from the shipped CSVs can differ from it in the last bit."""
    if isinstance(value, float):
        return float(f"{value:.12g}")
    if isinstance(value, list):
        return [_normalise_to_12_figures(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalise_to_12_figures(item) for key, item in value.items()}
    return value


@pytest.mark.parametrize(
    "file_name",
    [
        "national_scale.nc",
        "urban_scale.nc",
        "calliope-0.6.10.nc",
        "undeclared-ratio.nc",
        "undeclared-series.nc",
    ],
)
def test_a_file_that_imports_loads_into_a_network_that_validates(
    tmp_path: Path, file_name: str
) -> None:
    # Act
    network = _load(tmp_path, file_name)

    # Assert
    assert network.list_components("Tech")
    network.validate()


def test_a_file_named_for_no_calliope_reader_is_refused_naming_its_extension(
    tmp_path: Path,
) -> None:
    # Act
    with pytest.raises(NetworkLoadError) as refused:
        _load(tmp_path, "model.json")

    # Assert
    assert "'.json'" in (refused.value.detail or "")


def test_a_loaded_network_takes_a_series_indexed_by_the_dates_of_its_timesteps(
    tmp_path: Path,
) -> None:
    # Arrange
    network = _load(tmp_path, NATIONAL_SCALE)
    hours = pd.date_range("2005-01-01", periods=_SNAPSHOTS, freq="h")

    # Act
    network.get_component_handle("TechNode", "csp@region1_1").set(
        source_use_max=pd.Series([1.0] * _SNAPSHOTS, index=hours)
    )

    # Assert
    held = network.get_component_handle("TechNode", "csp@region1_1").find_value("source_use_max")
    assert normalise_held_value(held) == (1.0,) * _SNAPSHOTS


def test_a_model_yaml_loads_into_the_network_its_netcdf_file_holds(tmp_path: Path) -> None:
    # Act
    from_yaml, from_netcdf = (
        _load(tmp_path, file_name) for file_name in (SHIPPED_NATIONAL_SCALE, NATIONAL_SCALE)
    )

    # Assert
    held = {
        label: {
            (component.component_type, component.name): _normalise_to_12_figures(
                component.model_dump(mode="json")
            )
            for component in network.model.components
        }
        for label, network in (("yaml", from_yaml), ("netcdf", from_netcdf))
    }
    assert held["netcdf"]
    assert held["yaml"] == held["netcdf"]
    assert _normalise_to_12_figures(
        from_yaml.model.model_dump(mode="json")
    ) == _normalise_to_12_figures(from_netcdf.model.model_dump(mode="json"))
