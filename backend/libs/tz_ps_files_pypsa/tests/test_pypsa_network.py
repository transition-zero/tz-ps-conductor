from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa.pypsa_network import (
    UnexportableValueKindError,
    build_pypsa_network,
    build_pypsa_network_with_snapshots,
    set_series,
)
from tz_ps_models import (
    ComponentKey,
    DimensionLabel,
    InvalidSnapshotWeightingsError,
    NetworkDimension,
    NetworkModel,
    NetworkStatus,
    Parameter,
)
from tz_ps_models.parameter import ValueKind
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


def _mixed_network() -> NetworkModel:
    """Two generators whose attributes differ, and two loads of which one holds a series.

    `gen_2` sets neither `p_nom` nor `marginal_cost`, and `load_2` holds a series
    for `p_set` where `load_1` holds a number.
    """
    return NetworkModel.model_validate(
        {
            "name": "mixed",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("2024-01-01", "2024-01-02"),
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 500.0},
                {
                    "component_type": "Load",
                    "name": "load_2",
                    "bus": "zone_1",
                    "p_set": (100.0, 200.0),
                },
                {
                    "component_type": "Generator",
                    "name": "gen_1",
                    "bus": "zone_1",
                    "p_nom": 2000.0,
                    "marginal_cost": 10.0,
                },
                {"component_type": "Generator", "name": "gen_2", "bus": "zone_1"},
            ],
        }
    )


class TestOneAddForEachComponentType:
    """PyPSA charges its validation and its frame work once for each ``add`` call.

    A network of a few thousand components took tens of seconds to build with one
    call for each component.
    """

    def test_each_type_takes_one_add(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        model = _mixed_network()
        added = _record_added_types(monkeypatch, model)

        # Act
        build_pypsa_network(model)

        # Assert
        assert sorted(added) == ["Bus", "Generator", "Load"]

    def test_a_component_holding_a_curve_takes_an_add_of_its_own(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        model = _two_link_network()
        added = _record_added_types(monkeypatch, model)

        # Act
        build_pypsa_network(model)

        # Assert
        assert sorted(added) == ["Bus", "Link", "Link"]

    def test_a_series_on_a_component_holding_a_curve_survives_the_dynamic_frame(self) -> None:
        # The bulk frame is assigned before the curve component's own add, so that
        # add extends the frame rather than the frame replacing its column.
        pypsa_network = build_pypsa_network(_two_link_network())

        varying = pypsa_network.components["Link"].dynamic["p_max_pu"]
        assert sorted(varying.columns) == ["curved", "flat"]
        assert list(varying["curved"]) == pytest.approx([0.8, 0.9])
        assert list(varying["flat"]) == pytest.approx([0.4, 0.5])

    def test_a_component_holding_a_curve_keeps_its_place_in_the_model_order(self) -> None:
        # The export writes the static index, so a changed order comes back on a read.
        pypsa_network = build_pypsa_network(_two_link_network())

        assert list(pypsa_network.links.index) == ["curved", "flat"]
        columns = pypsa_network.components["Link"].dynamic["p_max_pu"].columns
        assert list(columns) == ["curved", "flat"]

    def test_an_absent_static_takes_pypsas_own_default(self) -> None:
        # `gen_2` sets no `p_nom` and no `marginal_cost`, and PyPSA's default for
        # each is 0, not NaN.
        pypsa_network = build_pypsa_network(_mixed_network())

        assert pypsa_network.generators.at["gen_2", "p_nom"] == 0.0
        assert pypsa_network.generators.at["gen_2", "marginal_cost"] == 0.0

    def test_a_component_with_no_series_takes_no_column_in_the_dynamic_frame(self) -> None:
        # `load_1` holds a number for `p_set`, so only `load_2` earns a column.
        pypsa_network = build_pypsa_network(_mixed_network())

        assert list(pypsa_network.components["Load"].dynamic["p_set"].columns) == ["load_2"]

    def test_the_component_holding_a_number_keeps_it(self) -> None:
        pypsa_network = build_pypsa_network(_mixed_network())

        assert pypsa_network.loads.at["load_1", "p_set"] == 500.0


def _two_link_network() -> NetworkModel:
    """Two links of which one holds a curve, so the Link type takes two adds.

    Each link also holds a per-timestep ``p_max_pu``. ``curved`` is the first of the
    two, where the add of its curve is the last of the type.
    """
    return NetworkModel.model_validate(
        {
            "name": "two-links",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("h0", "h1"),
            "components": [
                {"component_type": "Bus", "name": "gas"},
                {"component_type": "Bus", "name": "elec"},
                {
                    "component_type": "Link",
                    "name": "curved",
                    "bus0": "gas",
                    "bus1": "elec",
                    "p_nom": 100.0,
                    "efficiency": {0.0: 0.0, 0.5: 0.50, 1.0: 0.60},
                    "p_max_pu": (0.8, 0.9),
                },
                {
                    "component_type": "Link",
                    "name": "flat",
                    "bus0": "gas",
                    "bus1": "elec",
                    "p_nom": 100.0,
                    "efficiency": 0.55,
                    "p_max_pu": (0.4, 0.5),
                },
            ],
        }
    )


def _record_added_types(monkeypatch: pytest.MonkeyPatch, model: NetworkModel) -> list[str]:
    """The component type of each ``pypsa.Network.add`` call, as the calls happen.

    Only the model's own types: ``pypsa.Network()`` adds its standard line and
    transformer types through the same call.
    """
    wanted = {component.component_type for component in model.components}
    added: list[str] = []
    original = pypsa.Network.add

    def record(self: pypsa.Network, class_name: str, *args: Any, **kwargs: Any) -> Any:
        if class_name in wanted:
            added.append(class_name)
        return original(self, class_name, *args, **kwargs)

    monkeypatch.setattr(pypsa.Network, "add", record)
    return added


def _stochastic_network(*parameters: Parameter) -> NetworkModel:
    """One bus over two timesteps, with a load, a solar generator whose availability is a
    series and a gas generator. The stochastic scenarios are ``low`` and ``high``, shown
    as "Low price" and "High price", and each of ``parameters`` goes on the generator its
    test names."""
    model = NetworkModel.model_validate(
        {
            "name": "stochastic",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": ("h0", "h1"),
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 1.0},
                {
                    "component_type": "Generator",
                    "name": "solar",
                    "bus": "zone_1",
                    "p_nom": 5.0,
                    "p_max_pu": (0.5, 1.0),
                },
                {
                    "component_type": "Generator",
                    "name": "gas",
                    "bus": "zone_1",
                    "p_nom": 2.0,
                    "marginal_cost": 60.0,
                },
            ],
        }
    )
    model.set_dimensions(
        [
            NetworkDimension(
                name="scenario",
                labels=(
                    DimensionLabel(key="low", name="Low price"),
                    DimensionLabel(key="high", name="High price"),
                ),
                data={"weight": (0.4, 0.6)},
            )
        ]
    )
    return model


def _set_member(model: NetworkModel, name: str, parameter: Parameter) -> None:
    generator = model.find_component(ComponentKey(name=name, component_type="Generator"))
    assert generator is not None
    generator.set_parameter(parameter, check_capability=False)


def _constant(attribute: str, value: float) -> Parameter:
    return Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


class TestStochasticScenarios:
    def test_each_label_is_a_pypsa_scenario_under_its_display_name_with_its_weight(self) -> None:
        pypsa_network = build_pypsa_network(_stochastic_network())

        assert pypsa_network.has_scenarios
        assert pypsa_network.scenario_weightings["weight"].to_dict() == {
            "Low price": 0.4,
            "High price": 0.6,
        }

    def test_a_network_that_holds_no_dimension_builds_with_no_scenario(self) -> None:
        model = _stochastic_network()
        model.set_dimensions([])

        pypsa_network = build_pypsa_network(model)

        assert not pypsa_network.has_scenarios

    def test_a_network_built_for_a_file_holds_each_member_under_its_scenario(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "gas", _constant("marginal_cost[scenario=high]", 100.0))

        # Act
        pypsa_network = build_pypsa_network_with_snapshots(model, ["h0", "h1"])

        # Assert
        assert pypsa_network.has_scenarios
        generators = pypsa_network.generators
        assert generators.at[("High price", "gas"), "marginal_cost"] == 100.0
        assert generators.at[("Low price", "gas"), "marginal_cost"] == 60.0
        assert "marginal_cost[scenario=high]" not in generators.columns

    def test_a_network_built_for_a_file_holds_each_result_under_its_scenario(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "gas", _constant("p_nom_opt[scenario=low]", 6.0))
        _set_member(model, "gas", _constant("p_nom_opt[scenario=high]", 7.0))
        _set_member(model, "gas", Parameter(attribute="p[scenario=low]", values=(1.0, 2.0)))
        _set_member(model, "gas", Parameter(attribute="p[scenario=high]", values=(3.0, 4.0)))
        model.status = NetworkStatus.SUCCEEDED

        # Act
        pypsa_network = build_pypsa_network_with_snapshots(model, ["h0", "h1"])

        # Assert
        assert pypsa_network.generators.p_nom_opt.to_dict() == {
            ("Low price", "solar"): 0.0,
            ("Low price", "gas"): 6.0,
            ("High price", "solar"): 0.0,
            ("High price", "gas"): 7.0,
        }
        held = pypsa_network.generators_t.p
        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "gas"): [1.0, 2.0],
            ("High price", "gas"): [3.0, 4.0],
        }

    def test_a_constant_member_is_the_value_of_its_own_scenario_alone(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "gas", _constant("marginal_cost[scenario=high]", 100.0))

        # Act
        generators = build_pypsa_network(model).generators

        # Assert
        assert generators.at[("High price", "gas"), "marginal_cost"] == 100.0
        assert generators.at[("Low price", "gas"), "marginal_cost"] == 60.0
        assert "marginal_cost[scenario=high]" not in generators.columns

    def test_a_constant_member_of_a_whole_number_attribute_keeps_the_columns_type(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "gas", _constant("min_up_time[scenario=high]", 2.0))

        # Act
        generators = build_pypsa_network(model).generators

        # Assert
        assert generators.at[("High price", "gas"), "min_up_time"] == 2
        assert generators["min_up_time"].dtype == "int64"

    def test_a_series_member_is_the_series_of_its_own_scenario_alone(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(
            model, "solar", Parameter(attribute="p_max_pu[scenario=high]", values=(0.1, 0.2))
        )

        # Act
        held = build_pypsa_network(model).generators_t.p_max_pu

        # Assert
        assert held.columns.names == ["scenario", "name"]
        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "solar"): [0.5, 1.0],
            ("High price", "solar"): [0.1, 0.2],
        }
        assert "p_max_pu[scenario=high]" not in build_pypsa_network(model).generators.columns

    def test_a_series_no_scenario_changes_is_the_series_of_every_scenario(self) -> None:
        held = build_pypsa_network(_stochastic_network()).generators_t.p_max_pu

        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "solar"): [0.5, 1.0],
            ("High price", "solar"): [0.5, 1.0],
        }

    def test_a_scenario_with_no_series_of_its_own_takes_the_constant_as_a_series(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(
            model, "gas", Parameter(attribute="marginal_cost[scenario=high]", values=(90.0, 110.0))
        )

        # Act
        held = build_pypsa_network(model).generators_t.marginal_cost

        # Assert
        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "gas"): [60.0, 60.0],
            ("High price", "gas"): [90.0, 110.0],
        }

    def test_a_constant_member_replaces_the_series_the_other_scenarios_share(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "solar", _constant("p_max_pu[scenario=high]", 0.25))

        # Act
        held = build_pypsa_network(model).generators_t.p_max_pu

        # Assert
        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "solar"): [0.5, 1.0],
            ("High price", "solar"): [0.25, 0.25],
        }

    def test_a_series_frame_laid_after_the_build_goes_to_its_scenario(self) -> None:
        # Arrange
        model = _stochastic_network()
        pypsa_network = build_pypsa_network(model)
        snapshots = pypsa_network.snapshots
        plain = pd.DataFrame({"load_1": [1.0, 2.0]}, index=snapshots)
        member = pd.DataFrame({"load_1": [3.0, 4.0]}, index=snapshots)

        # Act
        set_series(
            pypsa_network,
            model,
            [
                SimpleNamespace(component_type="Load", attribute="p_set", frame=plain),
                SimpleNamespace(
                    component_type="Load", attribute="p_set[scenario=high]", frame=member
                ),
            ],
        )

        # Assert
        held = pypsa_network.loads_t.p_set
        assert {column: held[column].tolist() for column in held.columns} == {
            ("Low price", "load_1"): [1.0, 2.0],
            ("High price", "load_1"): [3.0, 4.0],
        }

    def test_an_earlier_solves_results_stay_out_of_the_build(self) -> None:
        # Arrange
        model = _stochastic_network()
        _set_member(model, "gas", _constant("p_nom_opt[scenario=high]", 7.0))
        _set_member(model, "solar", _constant("p_nom_opt", 5.0))
        _set_member(model, "gas", Parameter(attribute="p[scenario=high]", values=(1.0, 2.0)))
        _set_member(model, "gas", Parameter(attribute="p", values=(3.0, 4.0)))
        model.status = NetworkStatus.SUCCEEDED

        # Act
        pypsa_network = build_pypsa_network(model)

        # Assert
        assert pypsa_network.generators.p_nom_opt.tolist() == [0.0, 0.0, 0.0, 0.0]
        assert pypsa_network.generators_t.p.empty

    def test_a_result_frame_laid_after_the_build_stays_out(self) -> None:
        # Arrange
        model = _stochastic_network()
        pypsa_network = build_pypsa_network(model)
        frame = pd.DataFrame({"gas": [1.0, 2.0]}, index=pypsa_network.snapshots)

        # Act
        set_series(
            pypsa_network,
            model,
            [
                SimpleNamespace(component_type="Generator", attribute=attribute, frame=frame)
                for attribute in ("p", "p[scenario=high]")
            ],
        )

        # Assert
        assert pypsa_network.generators_t.p.empty

    def test_a_series_frame_of_a_network_with_no_scenario_is_laid_as_it_is(self) -> None:
        # Arrange
        model = _single_bus_network(generator_capacity=2000)
        model.timesteps = ("h0", "h1")
        pypsa_network = build_pypsa_network(model)
        frame = pd.DataFrame({"load_1": [1.0, 2.0]}, index=pypsa_network.snapshots)

        # Act
        set_series(
            pypsa_network,
            model,
            [SimpleNamespace(component_type="Load", attribute="p_set", frame=frame)],
        )

        # Assert
        assert pypsa_network.loads_t.p_set is frame
