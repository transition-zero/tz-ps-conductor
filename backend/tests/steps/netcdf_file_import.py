from __future__ import annotations

import importlib.metadata
import json
from dataclasses import dataclass
from pathlib import Path

import pandas as pd
import pypsa
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP, NetworkLoadError

from tz_ps_composer.dependencies import get_warehouse
from tz_ps_composer.network import Network


@dataclass
class NetcdfImportContext:
    path: Path | None = None
    network: Network | None = None
    separately_produced: Network | None = None
    error: BaseException | None = None


@pytest.fixture
def netcdf_import_context() -> NetcdfImportContext:
    return NetcdfImportContext()


def _write(network: pypsa.Network, path: Path) -> Path:
    network.export_to_netcdf(str(path))
    return path


@given('a NetCDF file written by PyPSA holding a network named "small-net"')
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    netcdf_import_context.path = _write(pypsa.Network(name="small-net"), tmp_path / "net.nc")


@given("that network has 2 Bus components and 1 Generator component")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.path is not None
    network = pypsa.Network(name="small-net")
    network.add("Bus", "b0")
    network.add("Bus", "b1")
    network.add("Generator", "g0", bus="b0")
    _write(network, netcdf_import_context.path)


@given("a NetCDF file written by PyPSA")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="round-trip")
    network.add("Bus", "b0")
    network.add("Generator", "g0", bus="b0")
    netcdf_import_context.path = _write(network, tmp_path / "net.nc")


@given("a NetCDF file written by PyPSA whose network has no name")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="")
    network.add("Bus", "b0")
    netcdf_import_context.path = _write(network, tmp_path / "unnamed.nc")


@given("a NetCDF file written by PyPSA whose network has no components")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    netcdf_import_context.path = _write(pypsa.Network(name="skeleton"), tmp_path / "empty.nc")


@given("a NetCDF file whose snapshots are a pandas MultiIndex")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="multi-period")
    network.add("Bus", "b0")
    times = pd.date_range("2030-01-01", periods=2, freq="h")
    # pypsa types `snapshots` as a plain Sequence, but a MultiIndex is what a
    # multi-period model carries and is the whole point of this fixture.
    network.snapshots = pd.MultiIndex.from_product(  # type: ignore[assignment]
        [[2030, 2040], times], names=["period", "timestep"]
    )
    netcdf_import_context.path = _write(network, tmp_path / "multi.nc")


@given("a warehouse holding no stored networks")
def _() -> None:
    assert get_warehouse().networks.list() == []


@given("the composer Network produced by loading that file and calling import_network")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.path is not None
    loaded = pypsa.Network(str(netcdf_import_context.path))
    netcdf_import_context.separately_produced = Network.import_network("pypsa", loaded)


@given('an installation where no file importer is registered for "pypsa"')
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    # The extra is installed wherever this suite runs, so absence is simulated by
    # emptying the one entry-point group rather than uninstalling anything. Scoped to
    # that group: other callers read their own during this scenario.
    real = importlib.metadata.entry_points

    def without_any_file_loader(*, group: str) -> object:
        if group == FILE_LOADER_ENTRY_POINT_GROUP:
            return importlib.metadata.EntryPoints()
        return real(group=group)

    monkeypatch.setattr(importlib.metadata, "entry_points", without_any_file_loader)


def _import(context: NetcdfImportContext) -> None:
    assert context.path is not None
    try:
        context.network = Network.load_network_file("pypsa", context.path)
    except BaseException as exc:  # noqa: BLE001 - the scenarios assert on what was raised
        context.error = exc


@when('the file is passed to the file-import entrypoint for the "pypsa" framework')
@when("the file is passed to the file-import entrypoint")
@when("the same file is passed to the file-import entrypoint")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    _import(netcdf_import_context)


@when(parsers.parse('the file is passed to the file-import entrypoint naming the network "{name}"'))
def _(netcdf_import_context: NetcdfImportContext, name: str) -> None:
    assert netcdf_import_context.path is not None
    netcdf_import_context.network = Network.load_network_file(
        "pypsa", netcdf_import_context.path, name=name
    )


@when('a .nc path is passed to the file-import entrypoint for the "pypsa" framework')
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    netcdf_import_context.path = tmp_path / "never-read.nc"
    _import(netcdf_import_context)


@then('a composer Network named "small-net" is returned')
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.error is None
    assert netcdf_import_context.network is not None
    assert netcdf_import_context.network.name == "small-net"


@then(parsers.parse('a composer Network called "{name}" is returned'))
def _(netcdf_import_context: NetcdfImportContext, name: str) -> None:
    assert netcdf_import_context.network is not None
    assert netcdf_import_context.network.name == name


@then("it holds 2 Bus components and 1 Generator component")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    network = netcdf_import_context.network
    assert network is not None
    assert len(network.list_components("Bus")) == 2
    assert len(network.list_components("Generator")) == 1


@then("the returned Network's version is None")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None
    assert netcdf_import_context.network.version is None


@then("the warehouse still holds no stored networks")
def _() -> None:
    assert get_warehouse().networks.list() == []


@then("the returned Network's model equals the separately-produced one's model")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None
    assert netcdf_import_context.separately_produced is not None
    assert netcdf_import_context.network == netcdf_import_context.separately_produced


@then("a composer Network is returned")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None


@then("it holds no components")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None
    assert len(netcdf_import_context.network.components) == 0


@then("it carries the file's timesteps")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.path is not None
    assert netcdf_import_context.network is not None
    expected = tuple(
        str(snapshot) for snapshot in pypsa.Network(str(netcdf_import_context.path)).snapshots
    )
    assert netcdf_import_context.network.model.timesteps == expected


@then("no error is raised")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.error is None


@then("an ImportError is raised naming the extra that installs it")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    error = netcdf_import_context.error
    assert isinstance(error, ImportError)
    assert "pypsa" in str(error)


@then("it is not a NetworkLoadError, because no file was read")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert not isinstance(netcdf_import_context.error, NetworkLoadError)


@then("the file loads successfully but the import fails")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.path is not None
    pypsa.Network(str(netcdf_import_context.path))
    assert netcdf_import_context.error is not None


@then("the failure names structured or MultiIndex timesteps as the reason")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    message = str(netcdf_import_context.error).lower()
    assert "multiindex" in message or "structured" in message


@then("the failure is not one of the load reason codes, because the load succeeded")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert not isinstance(netcdf_import_context.error, NetworkLoadError)


@then("no composer Network is returned")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is None


@given("a NetCDF file written by PyPSA whose buses carry a column PyPSA does not declare")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    # Written onto the static table directly, which is how a fork's own column reaches a
    # file: PyPSA's own `add` would refuse a keyword it does not declare.
    network = pypsa.Network(name="forked")
    network.add("Bus", "b0")
    network.components["buses"].static["country"] = "DE"
    netcdf_import_context.path = _write(network, tmp_path / "forked.nc")


@given("a NetCDF file written by PyPSA holding a carrier with an empty name")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="unnamed-carrier")
    network.add("Bus", "b0")
    network.add("Carrier", "AC")
    carriers = network.components["carriers"].static
    carriers.loc[""] = carriers.loc["AC"]
    netcdf_import_context.path = _write(network, tmp_path / "unnamed.nc")


@then(parsers.parse('the bus carries "{attribute}" with the value it held in the file'))
def _(netcdf_import_context: NetcdfImportContext, attribute: str) -> None:
    bus = _only_bus(netcdf_import_context)
    assert bus.unmapped.get(attribute) == "DE"


@then("the bus is still the framework's own Bus type, not a generic component")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    from tz_ps_pypsa.models import Bus

    assert isinstance(_only_bus(netcdf_import_context), Bus)


@then(parsers.parse('"{attribute}" is not reported as an attribute of the type'))
def _(netcdf_import_context: NetcdfImportContext, attribute: str) -> None:
    assert attribute not in _only_bus(netcdf_import_context).metadata


@then("the named carriers are imported")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None
    assert {c.name for c in netcdf_import_context.network.model.list_components("Carrier")} == {
        "AC"
    }


@then("no component has an empty name")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    assert netcdf_import_context.network is not None
    assert all(c.name.strip() for c in netcdf_import_context.network.model.components)


def _only_bus(context: NetcdfImportContext) -> ComponentModel:
    assert context.network is not None
    buses = context.network.model.list_components("Bus")
    assert len(buses) == 1
    return buses[0]


@given("a NetCDF file whose generator carries a marginal_cost curve")
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="curve-net")
    network.add("Bus", "b0")
    network.add(
        "Generator",
        "g0",
        bus="b0",
        p_nom=400,
        marginal_cost={0.0: 0.0, 0.5: 30.0, 1.0: 75.0},
    )
    assert network.components["Generator"].has_piecewise("marginal_cost")
    netcdf_import_context.path = _write(network, tmp_path / "curve.nc")


@then("the generator keeps its p_nom of 400")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    network = netcdf_import_context.network
    assert network is not None
    generator = network.find_component("Generator", "g0")
    assert generator is not None
    assert getattr(generator, "p_nom", None) == 400


@then("the generator holds the marginal_cost curve")
def _(netcdf_import_context: NetcdfImportContext) -> None:
    network = netcdf_import_context.network
    assert network is not None
    generator = network.find_component("Generator", "g0")
    assert generator is not None
    curve = next(p for p in generator.parameters if p.attribute == "marginal_cost")
    assert curve.value_kind is ValueKind.CURVE
    assert curve.x_values == (0.0, 0.5, 1.0)
    assert curve.values == (0.0, 30.0, 75.0)


@given(
    "a NetCDF file whose generator carries start_up_cost and shut_down_cost series over 3 snapshots"
)
def _(netcdf_import_context: NetcdfImportContext, tmp_path: Path) -> None:
    network = pypsa.Network(name="cost-net")
    network.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add(
        "Generator",
        "g0",
        bus="b0",
        p_nom=400,
        start_up_cost=[1.0, 2.0, 3.0],
        shut_down_cost=[4.0, 5.0, 6.0],
    )
    assert "g0" in network.generators_t.start_up_cost.columns
    netcdf_import_context.path = _write(network, tmp_path / "costs.nc")


@then(
    parsers.re(
        r"the generator carries the (?P<attribute>\w+) series (?P<values>\[.*\]) "
        r"over the file.s timesteps$"
    )
)
def _(netcdf_import_context: NetcdfImportContext, attribute: str, values: str) -> None:
    network = netcdf_import_context.network
    assert network is not None
    generator = network.find_component("Generator", "g0")
    assert generator is not None
    series = next(p for p in generator.parameters if p.attribute == attribute)
    assert series.value_kind is ValueKind.SERIES
    assert series.values == tuple(json.loads(values))
    assert network.model.timesteps == (
        "2024-01-01T00:00:00",
        "2024-01-01T01:00:00",
        "2024-01-01T02:00:00",
    )
