from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

import pandas as pd
import pypsa
import tz_ps_pypsa
from tz_ps_models import Framework

from tests.acceptance.drivers.interfaces import Curve, Weighting

_BUS = "electricity"
_GENERATOR = ("gas", 100.0)


def build_pypsa_network(
    snapshots: Sequence[str],
    weightings: Mapping[str, Weighting],
    generator: tuple[str, float] | None = None,
) -> pypsa.Network:
    """A weighting left out keeps PyPSA's default of 1 at every snapshot. ``generator`` is
    the name and the nominal power of the network's one generator, or None for ``gas`` at
    100."""
    network = pypsa.Network()
    network.set_snapshots(list(pd.DatetimeIndex(list(snapshots))))
    network.add("Bus", _BUS)
    network.add("Load", "demand", bus=_BUS, p_set=10.0)
    name, nominal_power = generator or _GENERATOR
    network.add("Generator", name, bus=_BUS, p_nom=nominal_power, marginal_cost=50.0)
    for name, values in weightings.items():
        network.snapshot_weightings[name] = (
            list(values) if isinstance(values, Sequence) else [values] * len(snapshots)
        )
    return network


def write_pypsa_file(
    path: Path,
    snapshots: Sequence[str],
    weightings: Mapping[str, Weighting],
    generator: tuple[str, float] | None = None,
) -> Path:
    build_pypsa_network(snapshots, weightings, generator).export_to_netcdf(path)
    return path


def write_pypsa_file_with_curves(path: Path, attribute: str, curves: Mapping[str, Curve]) -> Path:
    """One generator for each of ``curves``, holding its curve on ``attribute`` with the
    breakpoints in the order given. PyPSA pads a shorter curve to the longest one."""
    network = pypsa.Network()
    network.add("Bus", _BUS)
    for name in curves:
        network.add("Generator", name, bus=_BUS, p_nom=100.0)
    output = _find_curve_output(attribute)
    length = max(len(curve) for curve in curves.values())
    padding = (float("nan"), float("nan"))
    rows = [
        [
            cell
            for curve in curves.values()
            for cell in (curve[row] if row < len(curve) else padding)
        ]
        for row in range(length)
    ]
    columns = [pair for name in curves for pair in ((name, output), (name, attribute))]
    network.components["Generator"].piecewise[attribute] = pd.DataFrame(
        rows,
        index=pd.Index(range(length), name="breakpoint"),
        columns=pd.MultiIndex.from_tuples(columns, names=["name", "attribute"]),
    )
    network.export_to_netcdf(path)
    return path


def _find_curve_output(attribute: str) -> str:
    """The attribute a generator's curve on ``attribute`` runs along, as the registry
    declares it."""
    generator = next(
        component_type
        for component_type in Framework.get(tz_ps_pypsa.FRAMEWORK_NAME).component_types
        if component_type.name == "Generator"
    )
    declared = next(
        parameter_type
        for parameter_type in generator.parameter_types
        if parameter_type.name == attribute
    )
    if declared.curve is None:
        raise ValueError(f"a generator's {attribute} takes no curve")
    return declared.curve.x
