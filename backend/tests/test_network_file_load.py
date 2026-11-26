import importlib.metadata
from pathlib import Path

import pypsa
import pytest
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP, NetworkLoadError
from tz_ps_pypsa.models import Bus

from tests.support.network_files import read_upload
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.network import Network


def _write(directory: Path, file_name: str) -> Path:
    path = directory / file_name
    path.write_bytes(read_upload(file_name))
    return path


def _export(network: pypsa.Network, path: Path) -> Path:
    network.export_to_netcdf(str(path))
    return path


def _build_curve_network() -> pypsa.Network:
    network = pypsa.Network(name="curve-net")
    network.add("Bus", "b0")
    network.add(
        "Generator", "g0", bus="b0", p_nom=400, marginal_cost={0.0: 0.0, 0.5: 30.0, 1.0: 75.0}
    )
    return network


def test_a_file_loaded_with_no_name_given_takes_the_name_the_file_holds(tmp_path: Path) -> None:
    # Act
    network = Network.load_network_file("pypsa", _write(tmp_path, "small-net.nc"))

    # Assert
    assert network.name == "small-net"
    assert (len(network.list_components("Bus")), len(network.list_components("Generator"))) == (
        2,
        1,
    )


def test_loading_a_file_persists_nothing(tmp_path: Path) -> None:
    # Arrange
    before = get_warehouse().networks.list()

    # Act
    network = Network.load_network_file("pypsa", _write(tmp_path, "small-net.nc"))

    # Assert
    assert network.version is None
    assert get_warehouse().networks.list() == before


@pytest.mark.parametrize("file_name", ["small-net.nc", "curve"])
def test_loading_a_file_builds_the_network_an_import_of_the_loaded_file_builds(
    tmp_path: Path, file_name: str
) -> None:
    # Arrange
    path = (
        _export(_build_curve_network(), tmp_path / "curve.nc")
        if file_name == "curve"
        else _write(tmp_path, file_name)
    )
    separately_produced = Network.import_network("pypsa", pypsa.Network(str(path)))

    # Act
    loaded = Network.load_network_file("pypsa", path)

    # Assert
    assert loaded == separately_produced


def test_a_file_with_no_components_keeps_the_snapshots_pypsa_reads(tmp_path: Path) -> None:
    # Arrange
    path = _write(tmp_path, "empty.nc")

    # Act
    network = Network.load_network_file("pypsa", path)

    # Assert
    assert len(network.components) == 0
    assert network.model.timesteps == tuple(
        str(snapshot) for snapshot in pypsa.Network(str(path)).snapshots
    )


def test_a_missing_pypsa_file_package_is_reported_as_a_missing_extra(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    # The extra is installed wherever this suite runs, so its absence is simulated by
    # emptying the one entry-point group, and only that group.
    real = importlib.metadata.entry_points

    def without_any_file_format(*, group: str) -> object:
        if group == NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP:
            return importlib.metadata.EntryPoints()
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", without_any_file_format)

    # Act
    with pytest.raises(ImportError) as raised:
        Network.load_network_file("pypsa", tmp_path / "never-read.nc")

    # Assert
    assert "pypsa" in str(raised.value)
    assert not isinstance(raised.value, NetworkLoadError)


def test_snapshots_that_name_a_period_fail_after_the_file_loads(tmp_path: Path) -> None:
    # Arrange
    path = _write(tmp_path, "multi-period.nc")
    pypsa.Network(str(path))

    # Act
    with pytest.raises(Exception) as raised:
        Network.load_network_file("pypsa", path)

    # Assert
    message = str(raised.value).lower()
    assert "multiindex" in message or "structured" in message
    assert not isinstance(raised.value, NetworkLoadError)


def test_a_column_the_framework_does_not_declare_keeps_the_framework_type(
    tmp_path: Path,
) -> None:
    # Act
    network = Network.load_network_file("pypsa", _write(tmp_path, "undeclared-column.nc"))

    # Assert
    (bus,) = network.model.list_components("Bus")
    assert isinstance(bus, Bus)
    assert bus.unmapped.get("country") == "DE"
    assert "country" not in bus.metadata


def test_a_row_with_no_name_is_left_out_and_the_named_rows_kept(tmp_path: Path) -> None:
    # Act
    network = Network.load_network_file("pypsa", _write(tmp_path, "unnamed-row.nc"))

    # Assert
    assert {carrier.name for carrier in network.model.list_components("Carrier")} == {"coal"}
    assert all(component.name.strip() for component in network.model.components)


def test_a_curve_on_marginal_cost_is_kept_beside_the_generators_capacity(tmp_path: Path) -> None:
    # Act
    network = Network.load_network_file(
        "pypsa", _export(_build_curve_network(), tmp_path / "curve.nc")
    )

    # Assert
    generator = network.find_component("Generator", "g0")
    assert generator is not None
    assert getattr(generator, "p_nom", None) == 400
    curve = next(p for p in generator.parameters if p.attribute == "marginal_cost")
    assert curve.value_kind is ValueKind.CURVE
    assert (curve.x_values.tolist(), curve.values.tolist()) == (
        [0.0, 0.5, 1.0],
        [0.0, 30.0, 75.0],
    )
