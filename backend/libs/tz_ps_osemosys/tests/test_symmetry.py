"""Anything this package writes, it can read back.

The property: for a network of any shape, `export_folder` refuses it, or the
folder it wrote comes back whole. A network that exports successfully and is
then refused by this package's own importer violates it, and so does one that
comes back missing something it held.

The read and write paths enforce the same validity rules, and a rule that ends
up on only one of them is invisible to tests that exercise one direction at a
time. A wrongness added to the catalogue below is checked on both sides at once.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_models.component import ComponentKey, ComponentModel
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_osemosys.config import OsemosysConfig, load_config
from tz_ps_osemosys.exporter import export_folder
from tz_ps_osemosys.importer import import_folder
from tz_ps_osemosys.validity import SINGLETON_NAMES

DATA = Path(__file__).parent / "data"


def _fixture(name: str = "two-region") -> NetworkModel:
    return import_folder(DATA / "csv", load_config(DATA / "config.yaml"), name=name).network


def _minimal(
    regions: Sequence[str] = ("REG1",), timesteps: Sequence[str] = ("2025",)
) -> NetworkModel:
    network = NetworkModel(name="minimal", framework_name="OSeMOSYS", timesteps=tuple(timesteps))
    for region in regions:
        network.add_or_replace(ComponentModel(name=region, component_type="region"))
    return network


def _hold(component: ComponentModel, parameter: Parameter) -> ComponentModel:
    # The catalogue's parameters are deliberately wrong, and the model's own
    # capability check would reject most of them before the exporter is reached.
    component.set_parameter(parameter, check_capability=False)
    return component


def _uncovered_component() -> NetworkModel:
    network = _minimal()
    network.add_or_replace(ComponentModel(name="WIDGET", component_type="widget"))
    return network


def _empty_trade_link() -> NetworkModel:
    network = _minimal(regions=("REG1", "REG2"))
    network.add_or_replace(ComponentModel(name="ELC", component_type="trade"))
    return network


def _parameter_on_the_wrong_owner() -> NetworkModel:
    network = _minimal()
    # OperationalLife belongs to a technology; a row carries only its owner's
    # name, so this would come back attached to a commodity.
    commodity = ComponentModel(name="ELC", component_type="commodity")
    _hold(
        commodity,
        Parameter(
            attribute="OperationalLife",
            value_kind=ValueKind.CONSTANT,
            values=(30.0,),
            coordinates=(("region", "REG1"),),
        ),
    )
    network.add_or_replace(commodity)
    return network


def _misnamed_singleton() -> NetworkModel:
    network = _minimal()
    # There is one model component per network and its name is fixed, because a
    # model-owned row carries no name column to distinguish a second one.
    model = ComponentModel(name="OTHER", component_type="model")
    _hold(
        model,
        Parameter(attribute="DepreciationMethod", value_kind=ValueKind.CONSTANT, values=(1.0,)),
    )
    network.add_or_replace(model)
    return network


def _undeclared_coordinate() -> NetworkModel:
    network = _minimal()
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    technology.set_parameter(
        Parameter(
            attribute="OperationalLife",
            value_kind=ValueKind.CONSTANT,
            values=(30.0,),
            coordinates=(("region", "NOWHERE"),),
        ),
    )
    network.add_or_replace(technology)
    return network


def _constant_on_a_year_axis() -> NetworkModel:
    network = _minimal(timesteps=("2025", "2030"))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    _hold(
        technology,
        Parameter(
            attribute="CapitalCost",
            value_kind=ValueKind.CONSTANT,
            values=(42.0,),
            coordinates=(("region", "REG1"),),
        ),
    )
    network.add_or_replace(technology)
    return network


def _series_without_a_year_axis() -> NetworkModel:
    network = _minimal(timesteps=("2025", "2030"))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    _hold(
        technology,
        Parameter(
            attribute="OperationalLife",
            values=(30.0, 30.0),
            coordinates=(("region", "REG1"),),
        ),
    )
    network.add_or_replace(technology)
    return network


def _undeclared_parameter() -> NetworkModel:
    network = _minimal()
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    _hold(
        technology,
        Parameter(
            attribute="NotAThing",
            value_kind=ValueKind.CONSTANT,
            values=(1.0,),
            coordinates=(("region", "REG1"),),
        ),
    )
    network.add_or_replace(technology)
    return network


def _described(
    name: str, component_type: str, **metadata: bool | int | float | str
) -> ComponentModel:
    # Metadata reaches a component as extra fields, which a typed keyword cannot
    # express.
    return ComponentModel(name=name, component_type=component_type, **metadata)


def _component_with_metadata() -> NetworkModel:
    network = _minimal()
    network.add_or_replace(_described("PWR_GAS", "technology", description="keep me"))
    return network


def _trade_link_with_metadata() -> NetworkModel:
    # A trade link has no set file of its own: it exists because a TradeRoute row
    # names two regions, so it appears later in the read than a set member does.
    network = _fixture("trade")
    link = network.get(ComponentKey(name="ELC", component_type="trade"))
    assert link is not None
    network.add_or_replace(link.model_copy(update={"description": "keep me"}))
    return network


CATALOGUE: dict[str, Callable[[], NetworkModel]] = {
    "a component whose type no declared set covers": _uncovered_component,
    "a trade link holding no parameters": _empty_trade_link,
    "a parameter belonging to another component type": _parameter_on_the_wrong_owner,
    "a singleton under the wrong name": _misnamed_singleton,
    "a coordinate value no set declares": _undeclared_coordinate,
    "a constant on an attribute indexed by year": _constant_on_a_year_axis,
    "a series on an attribute with no year axis": _series_without_a_year_axis,
    "a parameter the configuration does not declare": _undeclared_parameter,
    "no region": lambda: _minimal(regions=()),
    "no timesteps": lambda: _minimal(timesteps=()),
    "a timestep that is not a year": lambda: _minimal(timesteps=("y2020",)),
    "a timestep int() rejects but isdigit() accepts": lambda: _minimal(timesteps=("\u00b2",)),
    "a component carrying metadata": _component_with_metadata,
    "a trade link carrying metadata": _trade_link_with_metadata,
}


def _content(network: NetworkModel) -> dict[tuple[str, str], tuple[Any, ...]]:
    """Every component, with everything it holds.

    Comparing identities alone would let an export drop a component's parameters
    or its metadata and still look whole, so both are part of the comparison.
    """
    return {
        (component.component_type, component.name): (
            sorted(
                (p.attribute, tuple(p.coordinates), str(p.values)) for p in component.parameters
            ),
            sorted(component.metadata.items()),
        )
        for component in network.components
        # Import creates these whether or not a folder mentions them, so their
        # presence on one side and not the other is not a difference.
        if component.component_type not in SINGLETON_NAMES
    }


def _holds(network: NetworkModel, config: OsemosysConfig, out: Path) -> None:
    """Export refuses the network, or the folder it wrote comes back whole.

    "Whole" is both ways round. A component quietly dropped leaves a folder that
    imports perfectly well, just without it; a component invented on the way back
    is data nobody put there. Neither shows up if only one direction is checked.
    """
    try:
        export_folder(network, config, out)
    except Exception:
        return
    read_back = import_folder(out, config, name="round-trip").network
    assert _content(read_back) == _content(network)


@pytest.mark.parametrize("wrongness", sorted(CATALOGUE))
def test_a_wrong_network_is_refused_or_reads_back(wrongness: str, tmp_path: Path) -> None:
    _holds(CATALOGUE[wrongness](), load_config(DATA / "config.yaml"), tmp_path / "out")


def test_a_configuration_that_would_lose_an_index_position(tmp_path: Path) -> None:
    # A TradeRoute row identifies both of the link's regions. otoole's own
    # default declares it with one, so the wrongness is in the configuration
    # rather than in the network.
    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["TradeRoute"]["indices"] = ["REGION", "FUEL", "YEAR"]
    lossy = tmp_path / "lossy.yaml"
    lossy.write_text(yaml.safe_dump(declared), encoding="utf-8")

    network = _fixture("trade")
    link = network.get(ComponentKey(name="ELC", component_type="trade"))
    assert link is not None
    # Only the second region has nowhere to go, and a separate check reports
    # that. Dropping it leaves the declaration itself as the sole fault.
    for held in list(link.parameters_for("TradeRoute")):
        link.remove_series("TradeRoute", coordinates=held.coordinates)
    _hold(
        link,
        Parameter(attribute="TradeRoute", values=(1.0, 1.0), coordinates=(("region", "REG1"),)),
    )

    _holds(network, load_config(lossy), tmp_path / "out")


def test_a_destination_that_already_holds_files(tmp_path: Path) -> None:
    config = load_config(DATA / "config.yaml")
    out = tmp_path / "out"
    (out / "nested").mkdir(parents=True)
    (out / "nested" / "leftovers.csv").write_text("VALUE\nX\n", encoding="utf-8")

    _holds(_fixture(), config, out)


@pytest.mark.parametrize(
    "source,declaration", [("csv", "config"), ("trade-storage", "osemosys-full")]
)
def test_a_real_model_reads_back(source: str, declaration: str, tmp_path: Path) -> None:
    # Without this the property could be satisfied by an exporter that refused
    # everything.
    config = load_config(DATA / f"{declaration}.yaml")
    network = import_folder(DATA / source, config, name=source).network

    export_folder(network, config, tmp_path / "out")

    assert import_folder(tmp_path / "out", config, name="round-trip").network.components
