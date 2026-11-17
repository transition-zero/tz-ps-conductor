from __future__ import annotations

from types import SimpleNamespace

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa.pypsa_network import UnexportableValueKindError, build_pypsa_network
from tz_ps_models import ComponentKey, InvalidSnapshotWeightingsError, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME


def _single_bus_network(generator_capacity: float) -> NetworkModel:
    """One bus, one load of 500 MW, one generator sized by ``generator_capacity``."""
    return NetworkModel.model_validate(
        {
            "name": "example-1",
            "framework_name": FRAMEWORK_NAME,
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 500},
                {
                    "component_type": "Generator",
                    "name": "gen_1",
                    "bus": "zone_1",
                    "p_nom": generator_capacity,
                    "marginal_cost": 10,
                },
            ],
        }
    )


def test_export_builds_a_pypsa_network_mirroring_the_model() -> None:
    pypsa_network = build_pypsa_network(_single_bus_network(generator_capacity=2000))

    assert pypsa_network.name == "example-1"
    assert list(pypsa_network.buses.index) == ["zone_1"]
    assert list(pypsa_network.loads.index) == ["load_1"]
    assert list(pypsa_network.generators.index) == ["gen_1"]
    assert pypsa_network.generators.at["gen_1", "p_nom"] == 2000


def _time_resolved_network() -> NetworkModel:
    model = _single_bus_network(generator_capacity=2000)
    model.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")
    load = model.find_component(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    load.p_set = (100.0, 200.0, 150.0)
    return model


def test_export_carries_the_networks_timesteps_over_as_snapshots() -> None:
    pypsa_network = build_pypsa_network(_time_resolved_network())

    assert len(pypsa_network.snapshots) == 3


def test_export_carries_a_per_timestep_series_over() -> None:
    pypsa_network = build_pypsa_network(_time_resolved_network())

    varying = pypsa_network.components["Load"].dynamic["p_set"]["load_1"]
    assert [float(value) for value in varying] == pytest.approx([100.0, 200.0, 150.0])


def test_export_refuses_a_weighting_whose_count_is_not_the_snapshot_count() -> None:
    # Arrange
    model = _single_bus_network(generator_capacity=2000)
    model.timesteps = ("2024-01-01", "2024-01-02")
    model.set_snapshot_weightings({"objective": [3.0, 3.0]})
    model.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")

    # Act / Assert
    with pytest.raises(InvalidSnapshotWeightingsError, match="2 values for 3 snapshots"):
        build_pypsa_network(model)


def _part_load_network(demand: float) -> NetworkModel:
    """A gas plant whose efficiency rises with load, as a Link from gas to power.

    The curve says 50% efficient at half output and 60% at full output, so the
    plant burns more gas per MWh the less hard it runs.
    """
    return NetworkModel.model_validate(
        {
            "name": "ccgt",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("h0",),
            "components": [
                {"component_type": "Bus", "name": "gas"},
                {"component_type": "Bus", "name": "elec"},
                {
                    "component_type": "Generator",
                    "name": "gas_supply",
                    "bus": "gas",
                    "p_nom": 1000.0,
                    "marginal_cost": 25.0,
                },
                {
                    "component_type": "Link",
                    "name": "ccgt",
                    "bus0": "gas",
                    "bus1": "elec",
                    "p_nom": 100.0,
                    "efficiency": {0.0: 0.0, 0.5: 0.50, 1.0: 0.60},
                },
                {
                    "component_type": "Load",
                    "name": "demand",
                    "bus": "elec",
                    "p_set": demand,
                },
            ],
        }
    )


class TestExportingACurve:
    """A curve reaches PyPSA as the mapping it was written as.

    Sent as a list of y values instead, PyPSA accepts it as a per-timestep
    series: `has_piecewise` stays False, the numbers land in `links_t`, and the
    solve returns a confidently wrong answer with no error.
    """

    def test_the_rebuilt_network_holds_a_curve(self) -> None:
        rebuilt = build_pypsa_network(_part_load_network(50.0))

        assert rebuilt.components["Link"].has_piecewise("efficiency")

    def test_the_curve_is_not_sent_as_a_series(self) -> None:
        # pypsa keeps a key in links_t for every attribute that can vary, so the
        # test is that this link has no column in it rather than that the key
        # is absent.
        rebuilt = build_pypsa_network(_part_load_network(50.0))

        assert "ccgt" not in rebuilt.links_t.efficiency.columns

    def test_the_breakpoints_arrive_in_order(self) -> None:
        rebuilt = build_pypsa_network(_part_load_network(50.0))
        curve = rebuilt.components["Link"].piecewise["efficiency"]

        assert list(curve.xs("p_pu", level="attribute", axis=1)["ccgt"]) == [0.0, 0.5, 1.0]
        assert list(curve.xs("efficiency", level="attribute", axis=1)["ccgt"]) == [0.0, 0.5, 0.6]

    def test_the_solve_prices_the_part_load_penalty(self) -> None:
        # 50 MW out of a 100 MW plant sits on the second segment, so the plant
        # burns 85.71 MWh of gas rather than the 83.33 a flat 60% would need.
        rebuilt = build_pypsa_network(_part_load_network(50.0))
        rebuilt.optimize(solver_name="highs", include_objective_constant=False)

        assert rebuilt.links_t.p0["ccgt"].iloc[0] == pytest.approx(85.714, abs=0.01)

    def test_a_value_kind_with_no_export_is_refused(self) -> None:
        # The same discipline set_parameter applies: a kind added later fails
        # here rather than being sent as a list and read as a series.
        from tz_ps_files_pypsa.pypsa_network import _build_pypsa_arguments

        with pytest.raises(UnexportableValueKindError, match="no export for value kind"):
            # Deliberately not a ComponentModel: the point is a kind no model
            # can hold yet, which only a stand-in can carry.
            _build_pypsa_arguments(_HoldingAnUnknownKind())  # type: ignore[arg-type]


class _HoldingAnUnknownKind:
    """Stands in for a component holding a value kind the exporter does not know."""

    metadata: dict[str, object] = {}
    parameters = (
        SimpleNamespace(attribute="efficiency", value_kind="mystery", x_values=(), values=(1.0,)),
    )
