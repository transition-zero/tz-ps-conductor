from __future__ import annotations

import importlib.util
from dataclasses import dataclass
from typing import TYPE_CHECKING

import pytest
from tz_ps_solver_pypsa._size_estimate import calculate_estimated_solve_bytes

if TYPE_CHECKING:
    import pypsa

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)


@dataclass(frozen=True)
class _MeasuredSolve:
    snapshots: int
    buses: int
    generators: int
    links: int
    lines: int
    transformers: int
    storage_units: int
    loads: int
    peak_bytes: int
    error: float


# Two solves the estimate was fitted on, with the peak footprint measured on a Mac and the
# estimate's error against it as the measurement reported it.
_ZONAL_744 = _MeasuredSolve(744, 24, 2643, 35, 0, 0, 64, 24, 5_605_152_360, -0.011)
_MESHED_744 = _MeasuredSolve(744, 585, 1423, 0, 852, 96, 38, 489, 18_287_261_808, -0.029)


def _build_network(shape: _MeasuredSolve) -> pypsa.Network:
    import pypsa

    network = pypsa.Network()
    network.set_snapshots(range(shape.snapshots))
    network.add("Bus", [f"bus {i}" for i in range(shape.buses)])
    network.add("Generator", [f"gen {i}" for i in range(shape.generators)], bus="bus 0")
    network.add("Link", [f"link {i}" for i in range(shape.links)], bus0="bus 0", bus1="bus 1")
    network.add(
        "Line", [f"line {i}" for i in range(shape.lines)], bus0="bus 0", bus1="bus 1", x=0.1
    )
    network.add(
        "Transformer",
        [f"transformer {i}" for i in range(shape.transformers)],
        bus0="bus 0",
        bus1="bus 1",
        x=0.1,
    )
    network.add("StorageUnit", [f"storage {i}" for i in range(shape.storage_units)], bus="bus 0")
    network.add("Load", [f"load {i}" for i in range(shape.loads)], bus="bus 0")
    return network


@requires_pypsa
@pytest.mark.parametrize(
    "measured",
    [pytest.param(_ZONAL_744, id="zonal network"), pytest.param(_MESHED_744, id="meshed network")],
)
def test_the_estimate_is_within_its_measured_error_of_a_measured_peak(
    measured: _MeasuredSolve,
) -> None:
    # Arrange
    network = _build_network(measured)

    # Act
    estimate = calculate_estimated_solve_bytes(network)

    # Assert
    assert estimate / measured.peak_bytes - 1 == pytest.approx(measured.error, abs=0.0005)
