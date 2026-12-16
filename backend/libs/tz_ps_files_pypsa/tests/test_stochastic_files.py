"""A PyPSA file that holds stochastic scenarios, read and written.

The valley network is invented. A wind farm in the north feeds a town in the south over
a link, and a peaker stands beside the town. The stochastic scenarios are a wet year at
0.7 and a dry year at 0.3. In the dry year the town needs more and the peaker's fuel
costs more.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so the import can build components
import xarray as xr
from tz_ps_files_pypsa import PyPSANetCDF, load_pypsa_network
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    InvalidNetworkFileError,
    NetworkFileWarning,
    NetworkModel,
    NetworkStatus,
    Parameter,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import UnwritableNetworkError
from tz_ps_pypsa.statics import import_pypsa_network
from tz_ps_pypsa.stochastic_scenarios import find_scenario_member

_WET = "Wet Year 2031"
_DRY = "Année Sèche"
_WET_KEY = "wet-year-2031"
_DRY_KEY = "ann-e-s-che"
_WEIGHTS = {_WET: 0.7, _DRY: 0.3}
_WIND = [0.3, 0.6, 0.9, 0.4]
_TOWN = [2.0, 3.0, 4.0, 3.0]
_DRY_TOWN = [2.5, 3.5, 4.5, 3.5]


def _build_valley(
    weights: dict[str, float] | None = None, differing: Sequence[int] | None = None
) -> pypsa.Network:
    """``differing`` holds the position of each scenario whose peaker cost and town demand
    are its own, the last one alone when it is not given."""
    network = pypsa.Network(name="valley")
    network.set_snapshots(pd.date_range("2031-03-01", periods=4, freq="h").to_list())
    network.add("Bus", ["north", "south"])
    network.add("Link", "tie", bus0="north", bus1="south", p_nom=3.0)
    network.add("Load", "town", bus="south", p_set=_TOWN)
    network.add(
        "Generator",
        "wind",
        bus="north",
        p_nom_extendable=True,
        capital_cost=40.0,
        marginal_cost=1.0,
        p_max_pu=_WIND,
    )
    network.add(
        "Generator",
        "peaker",
        bus="south",
        p_nom_extendable=True,
        capital_cost=15.0,
        marginal_cost=70.0,
    )
    network.set_scenarios(_WEIGHTS if weights is None else weights)
    scenarios = list(network.scenarios)
    for position in [len(scenarios) - 1] if differing is None else differing:
        network.generators.loc[(scenarios[position], "peaker"), "marginal_cost"] = _cost_at(
            position, len(scenarios)
        )
        network.loads_t.p_set[(scenarios[position], "town")] = _town_at(position, len(scenarios))
    return network


def _cost_at(position: int, count: int) -> float:
    return 120.0 + 10.0 * (count - 1 - position)


def _town_at(position: int, count: int) -> list[float]:
    return [value + (count - 1 - position) for value in _DRY_TOWN]


def _solve(network: pypsa.Network) -> pypsa.Network:
    solved = network.optimize(solver_name="highs", log_to_console=False)
    # A file that already holds an objective would otherwise pass on the loaded value.
    assert solved == ("ok", "optimal"), solved
    return network


def _write(network: pypsa.Network, tmp_path: Path, name: str = "valley.nc") -> Path:
    path = tmp_path / name
    network.export_to_netcdf(str(path))
    return path


def _rewrite(source: Path, change: Callable[[xr.Dataset], xr.Dataset]) -> Path:
    """The file with ``change`` made to its dataset, for a file PyPSA would not write."""
    with xr.open_dataset(source) as dataset:
        loaded = dataset.load()
    path = source.with_name(f"changed-{source.name}")
    change(loaded).to_netcdf(path)
    return path


def _import_file(path: Path) -> NetworkModel:
    model = import_pypsa_network(load_pypsa_network(path), name="imported")
    _assert_every_member_is_of_a_label(model)
    return model


def _assert_every_member_is_of_a_label(model: NetworkModel) -> None:
    """``validate_members`` passes a name that does not parse as a member, so a name with
    two coordinates would be saved as it is."""
    keys = {label.key for dimension in model.dimensions for label in dimension.labels}
    for component in model.components:
        for parameter in component.parameters:
            if "[" not in parameter.attribute:
                continue
            member = find_scenario_member(parameter.attribute)
            assert member is not None and member.key in keys, (
                component.name,
                parameter.attribute,
            )
        # An import sets a member as a parameter alone, so no other holder has one.
        for name in (*component.metadata, *component.unmapped):
            assert "[" not in name, (component.name, name)


def _component(model: NetworkModel, component_type: str, name: str) -> ComponentModel:
    component = model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    return component


def _list_parameter_names(model: NetworkModel, component_type: str, name: str) -> list[str]:
    return sorted(
        parameter.attribute for parameter in _component(model, component_type, name).parameters
    )


def _held_series(value: object) -> np.ndarray:
    assert isinstance(value, np.ndarray), value
    return value


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    return [
        warning
        for record in caplog.records
        if (warning := NetworkFileWarning.find_in_log_record(record)) is not None
    ]


@pytest.fixture(params=["file", "memory"])
def imported(request: pytest.FixtureRequest, tmp_path: Path) -> NetworkModel:
    """The valley network, read from the file PyPSA writes and from PyPSA's own object."""
    network = _build_valley()
    if request.param == "memory":
        model = import_pypsa_network(network, name="imported")
        _assert_every_member_is_of_a_label(model)
        return model
    return _import_file(_write(network, tmp_path))


class TestTheReader:
    def test_a_stochastic_file_reads_into_the_frames_pypsa_holds(self, tmp_path: Path) -> None:
        # Arrange
        network = _build_valley()

        # Act
        read = load_pypsa_network(_write(network, tmp_path))

        # Assert
        assert read.scenario_weightings["weight"].to_dict() == _WEIGHTS
        generators = next(group for group in read.components if group.name == "Generator")
        assert generators.static.index.names == ["scenario", "name"]
        assert generators.static.at[(_DRY, "peaker"), "marginal_cost"] == 120.0
        assert generators.static.at[(_WET, "peaker"), "marginal_cost"] == 70.0
        loads = next(group for group in read.components if group.name == "Load")
        assert loads.dynamic["p_set"].columns.names == ["scenario", "name"]
        assert loads.dynamic["p_set"][(_DRY, "town")].tolist() == _DRY_TOWN

    def test_a_file_with_no_scenario_reads_with_no_scenario_weighting(self, tmp_path: Path) -> None:
        # Arrange
        network = pypsa.Network(name="plain")
        network.add("Bus", "north")
        network.add("Generator", "wind", bus="north", p_nom=2.0)

        # Act
        read = load_pypsa_network(_write(network, tmp_path))

        # Assert
        assert read.scenario_weightings.empty
        generators = next(group for group in read.components if group.name == "Generator")
        assert list(generators.static.index) == ["wind"]

    def test_a_curve_for_each_scenario_is_refused_with_a_message(self, tmp_path: Path) -> None:
        # Arrange
        def add_a_curve(dataset: xr.Dataset) -> xr.Dataset:
            dataset["generators_pw_marginal_cost"] = (
                ("scenario", "generators_pw_marginal_cost_bp", "generators_i"),
                np.zeros((2, 2, 2)),
            )
            return dataset

        path = _rewrite(_write(_build_valley(), tmp_path), add_a_curve)

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            load_pypsa_network(path)

        # Assert
        (problem,) = refused.value.problems
        assert problem.type == "curves-with-stochastic-scenarios"
        assert "generators_pw_marginal_cost" in problem.message
        assert "stochastic scenarios" in problem.message


class TestTheImport:
    def test_each_scenario_is_a_label_with_a_key_its_name_and_its_weight(
        self, imported: NetworkModel
    ) -> None:
        (dimension,) = imported.dimensions

        assert dimension.name == "scenario"
        assert [(label.key, label.name) for label in dimension.labels] == [
            (_WET_KEY, _WET),
            (_DRY_KEY, _DRY),
        ]
        assert dimension.data == {"weight": (0.7, 0.3)}

    def test_a_plain_value_is_the_value_of_the_first_scenario(self, imported: NetworkModel) -> None:
        peaker = _component(imported, "Generator", "peaker")

        assert peaker.metadata["marginal_cost"] == 70.0
        np.testing.assert_array_equal(
            _component(imported, "Load", "town").find_value("p_set"), _TOWN
        )

    def test_a_value_that_differs_in_a_scenario_is_a_member_of_its_label(
        self, imported: NetworkModel
    ) -> None:
        peaker = _component(imported, "Generator", "peaker")

        member = peaker.find_parameter(f"marginal_cost[scenario={_DRY_KEY}]")
        assert member is not None
        assert member.value_kind is ValueKind.CONSTANT
        assert member.values.tolist() == [120.0]

    def test_a_series_that_differs_in_a_scenario_is_a_series_member(
        self, imported: NetworkModel
    ) -> None:
        town = _component(imported, "Load", "town")

        member = town.find_parameter(f"p_set[scenario={_DRY_KEY}]")
        assert member is not None
        assert member.value_kind is ValueKind.SERIES
        assert member.values.tolist() == _DRY_TOWN

    def test_a_value_equal_in_every_scenario_is_stored_once_with_no_member(
        self, imported: NetworkModel
    ) -> None:
        assert _list_parameter_names(imported, "Generator", "wind") == ["p_max_pu"]
        assert _component(imported, "Generator", "wind").metadata["marginal_cost"] == 1.0
        assert _list_parameter_names(imported, "Link", "tie") == []

    def test_a_value_that_differs_for_one_component_is_a_member_of_that_component_alone(
        self, imported: NetworkModel
    ) -> None:
        members = {
            (component.component_type, component.name, parameter.attribute)
            for component in imported.components
            for parameter in component.parameters
            if "[" in parameter.attribute
        }

        assert members == {
            ("Generator", "peaker", f"marginal_cost[scenario={_DRY_KEY}]"),
            ("Load", "town", f"p_set[scenario={_DRY_KEY}]"),
        }

    def test_the_imported_network_passes_the_rules_of_a_save(self, imported: NetworkModel) -> None:
        imported.validate_dimensions()
        imported.validate_members()

    def test_the_import_names_the_scenario_that_gave_the_plain_values(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        path = _write(_build_valley(), tmp_path)

        # Act
        with caplog.at_level("WARNING"):
            _import_file(path)

        # Assert
        (warning,) = _list_warnings(caplog)
        assert warning.component_type == "scenario"
        assert f"the first, {_WET!r}" in warning.message
        assert "2 stochastic scenarios" in warning.message

    def test_two_names_that_reduce_to_one_key_get_keys_of_their_own(self, tmp_path: Path) -> None:
        # Arrange
        network = _build_valley({"High Gas": 0.5, "high-gas": 0.25, "HIGH GAS": 0.25})

        # Act
        model = _import_file(_write(network, tmp_path))

        # Assert
        (dimension,) = model.dimensions
        assert [(label.key, label.name) for label in dimension.labels] == [
            ("high-gas", "High Gas"),
            ("high-gas-2", "high-gas"),
            ("high-gas-3", "HIGH GAS"),
        ]
        peaker = _component(model, "Generator", "peaker")
        assert peaker.find_value("marginal_cost[scenario=high-gas-3]") == 120.0
        assert peaker.find_value("marginal_cost[scenario=high-gas-2]") is None

    def test_weights_that_do_not_sum_to_one_are_refused_with_a_message(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        def change_the_weights(dataset: xr.Dataset) -> xr.Dataset:
            dataset["scenario_weight"] = ("scenario", np.array([0.7, 0.2]))
            return dataset

        path = _rewrite(_write(_build_valley(), tmp_path), change_the_weights)

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            _import_file(path)

        # Assert
        (problem,) = refused.value.problems
        assert problem.type == "dimensions-invalid"
        assert "The weights must sum to 1, and they sum to 0.9." in problem.message
        assert problem.message.endswith(
            "Correct the stochastic scenarios in the file, then import it again."
        )

    def test_a_weight_that_is_text_is_refused_with_a_message(self, tmp_path: Path) -> None:
        # Arrange
        def write_text_weights(dataset: xr.Dataset) -> xr.Dataset:
            dataset["scenario_weight"] = ("scenario", np.array(["half", "half"], dtype=object))
            return dataset

        path = _rewrite(_write(_build_valley(), tmp_path), write_text_weights)

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            _import_file(path)

        # Assert
        assert [problem.type for problem in refused.value.problems] == ["dimensions-invalid"] * 2
        assert (
            f"The weight of the stochastic scenario {_WET!r} is 'half', which is not a number."
            in refused.value.problems[0].message
        )

    def test_a_scenario_name_no_label_can_hold_is_refused_with_a_message(self) -> None:
        # Arrange
        network = _build_valley({"wet\x00year": 0.7, "dry": 0.3})

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            import_pypsa_network(network, name="imported")

        # Assert
        (problem,) = refused.value.problems
        assert problem.type == "dimensions-invalid"
        assert "holds the NUL character" in problem.message
        assert problem.message.endswith(
            "Correct the stochastic scenarios in the file, then import it again."
        )

    def test_a_text_value_that_differs_between_scenarios_is_refused_at_its_place(self) -> None:
        # Arrange
        network = _build_valley()
        network.generators.loc[(_DRY, "peaker"), "bus"] = "north"

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            import_pypsa_network(network, name="imported")

        # Assert
        (problem,) = refused.value.problems
        assert (problem.type, problem.location) == (
            "value-by-stochastic-scenario",
            "Generator.peaker.bus",
        )
        assert f"differs in the stochastic scenario {_DRY!r}" in problem.message

    def test_a_number_pypsa_does_not_declare_that_differs_is_refused_for_that_reason(
        self,
    ) -> None:
        # Arrange
        network = _build_valley()
        network.generators["site_score"] = 1.0
        network.generators.loc[(_DRY, "wind"), "site_score"] = 2.0

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            import_pypsa_network(network, name="imported")

        # Assert
        (problem,) = refused.value.problems
        assert (problem.type, problem.location) == (
            "value-by-stochastic-scenario",
            "Generator.wind.site_score",
        )
        assert "PyPSA does not declare the attribute" in problem.message
        assert "only a number or a series" not in problem.message

    def test_a_switch_that_differs_between_scenarios_is_refused_at_its_place(self) -> None:
        # Arrange
        network = _build_valley()
        network.generators.loc[(_DRY, "wind"), "p_nom_extendable"] = False

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            import_pypsa_network(network, name="imported")

        # Assert
        assert [problem.location for problem in refused.value.problems] == [
            "Generator.wind.p_nom_extendable"
        ]

    def test_a_value_set_in_a_later_scenario_alone_is_a_member_over_the_default(self) -> None:
        # Arrange
        network = _build_valley()
        network.generators.loc[(_DRY, "wind"), "p_nom_max"] = 6.0

        # Act
        model = import_pypsa_network(network, name="imported")

        # Assert
        wind = _component(model, "Generator", "wind")
        assert "p_nom_max" not in wind.metadata
        assert wind.find_value(f"p_nom_max[scenario={_DRY_KEY}]") == 6.0

    def test_a_value_set_in_the_first_scenario_alone_leaves_the_default_as_a_member(self) -> None:
        # Arrange
        network = _build_valley()
        network.generators.loc[(_WET, "wind"), "p_nom_min"] = 1.5

        # Act
        model = import_pypsa_network(network, name="imported")

        # Assert
        wind = _component(model, "Generator", "wind")
        assert wind.metadata["p_nom_min"] == 1.5
        assert wind.find_value(f"p_nom_min[scenario={_DRY_KEY}]") == 0.0

    def test_a_series_held_by_one_scenario_alone_keeps_the_constant_of_the_others(self) -> None:
        # Arrange
        network = _build_valley()
        peaker_cost = network.generators_t.marginal_cost
        peaker_cost[(_DRY, "peaker")] = [100.0, 110.0, 120.0, 130.0]

        # Act
        model = import_pypsa_network(network, name="imported")

        # Assert
        peaker = _component(model, "Generator", "peaker")
        assert peaker.metadata["marginal_cost"] == 70.0
        member = peaker.find_parameter(f"marginal_cost[scenario={_DRY_KEY}]")
        assert member is not None
        assert member.values.tolist() == [100.0, 110.0, 120.0, 130.0]

    def test_a_series_the_first_scenario_alone_holds_leaves_a_constant_member(self) -> None:
        # Arrange
        network = _build_valley()
        network.generators_t.marginal_cost[(_WET, "peaker")] = [60.0, 65.0, 70.0, 75.0]

        # Act
        model = import_pypsa_network(network, name="imported")

        # Assert
        peaker = _component(model, "Generator", "peaker")
        np.testing.assert_array_equal(peaker.find_value("marginal_cost"), [60.0, 65.0, 70.0, 75.0])
        member = peaker.find_parameter(f"marginal_cost[scenario={_DRY_KEY}]")
        assert member is not None
        assert (member.value_kind, member.values.tolist()) == (ValueKind.CONSTANT, [120.0])

    def test_a_series_of_no_value_in_one_scenario_is_kept_and_reported(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        network = _build_valley()
        network.generators_t.marginal_cost[(_WET, "peaker")] = [60.0, 65.0, 70.0, 75.0]
        path = _write(network, tmp_path)

        # Act
        with caplog.at_level("WARNING"):
            model = _import_file(path)

        # Assert
        member = _component(model, "Generator", "peaker").find_parameter(
            f"marginal_cost[scenario={_DRY_KEY}]"
        )
        assert member is not None
        assert np.isnan(member.values).all()
        located = [
            warning
            for warning in _list_warnings(caplog)
            if warning.location == "Generator.peaker.marginal_cost"
        ]
        assert [f"no value in the stochastic scenario {_DRY!r}" in w.message for w in located] == [
            True
        ]
        assert "a solve does not use the default of the attribute there" in located[0].message

    def test_a_warning_about_a_value_the_scenarios_share_is_reported_once(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        network = _build_valley()
        network.links.loc[(slice(None), "tie"), "p_nom"] = -3.0

        # Act
        with caplog.at_level("WARNING"):
            import_pypsa_network(network, name="imported")

        # Assert
        assert [
            warning.location for warning in _list_warnings(caplog) if warning.name == "tie"
        ] == ["Link.tie.p_nom"]

    def test_a_file_with_scenarios_and_investment_periods_is_refused_with_a_message(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        network = pypsa.Network(name="both")
        network.set_snapshots(pd.MultiIndex.from_product([[2030, 2040], ["t0", "t1"]]))  # type: ignore[arg-type]
        network.set_investment_periods([2030, 2040])
        network.add("Bus", "north")
        network.add("Generator", "wind", bus="north", p_nom=2.0)
        network.set_scenarios(_WEIGHTS)
        path = _write(network, tmp_path)

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            _import_file(path)

        # Assert
        (problem,) = refused.value.problems
        assert problem.type == "structured-timesteps"
        assert "drops the investment periods" in problem.message


class TestASolvedFile:
    @pytest.fixture
    def solved(self) -> pypsa.Network:
        return _solve(_build_valley())

    def test_every_result_is_a_member_of_each_label_with_no_plain_value(
        self, solved: pypsa.Network, tmp_path: Path
    ) -> None:
        # Act
        model = _import_file(_write(solved, tmp_path))

        # Assert
        assert model.status is NetworkStatus.SUCCEEDED
        assert model.metadata["objective"] == pytest.approx(solved.objective)
        wind = _component(model, "Generator", "wind")
        assert wind.find_parameter("p_nom_opt") is None
        assert wind.find_parameter("p") is None
        for scenario, key in ((_WET, _WET_KEY), (_DRY, _DRY_KEY)):
            assert wind.find_value(f"p_nom_opt[scenario={key}]") == pytest.approx(
                solved.generators.p_nom_opt[(scenario, "wind")]
            )
            np.testing.assert_allclose(
                _held_series(wind.find_value(f"p[scenario={key}]")),
                solved.generators_t.p[(scenario, "wind")].to_numpy(),
            )
            np.testing.assert_allclose(
                _held_series(
                    _component(model, "Bus", "south").find_value(f"marginal_price[scenario={key}]")
                ),
                solved.buses_t.marginal_price[(scenario, "south")].to_numpy(),
            )

    def test_a_result_is_matched_to_its_label_by_name_whatever_the_order(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        solved = _solve(_build_valley({"zeta": 0.7, "alpha": 0.3}))
        path = _write(solved, tmp_path)
        assert list(pypsa.Network(str(path)).scenarios) == ["alpha", "zeta"]

        # Act
        model = _import_file(path)

        # Assert
        (dimension,) = model.dimensions
        assert [label.key for label in dimension.labels] == ["alpha", "zeta"]
        assert dimension.data == {"weight": (0.3, 0.7)}
        peaker = _component(model, "Generator", "peaker")
        assert peaker.metadata["marginal_cost"] == 120.0
        assert peaker.find_value("marginal_cost[scenario=zeta]") == 70.0
        np.testing.assert_allclose(
            _held_series(peaker.find_value("p[scenario=zeta]")),
            solved.generators_t.p[("zeta", "peaker")].to_numpy(),
        )


def _read_back(model: NetworkModel, tmp_path: Path) -> pypsa.Network:
    path = tmp_path / "written.nc"
    PyPSANetCDF().write(model, path)
    return pypsa.Network(str(path))


def _assert_equal_frames(written: pypsa.Network, expected: pypsa.Network) -> None:
    """The two hold the same components and series columns, and every number, bus
    reference and series of each, matched by scenario and name."""
    for component_type in ("Bus", "Link", "Load", "Generator"):
        held, wanted = written.components[component_type], expected.components[component_type]
        assert set(held.static.index) == set(wanted.static.index), component_type
        columns = [
            *wanted.static.select_dtypes("number").columns,
            *(column for column in ("bus", "bus0", "bus1") if column in wanted.static.columns),
        ]
        pd.testing.assert_frame_equal(
            held.static.reindex(wanted.static.index)[columns],
            wanted.static[columns],
            check_dtype=False,
            check_names=False,
        )
        for attribute, frame in wanted.dynamic.items():
            other = held.dynamic[attribute]
            assert set(other.columns) == set(frame.columns), (component_type, attribute)
            if frame.empty:
                continue
            pd.testing.assert_frame_equal(
                other.reindex(columns=frame.columns),
                frame,
                check_dtype=False,
                check_names=False,
                check_freq=False,
            )


_FOUR = {"low": 0.25, "high": 0.25, "mid": 0.25, "base": 0.25}
_THREE = {"low": 0.5, "high": 0.25, "mid": 0.25}


@pytest.mark.parametrize(
    ("weights", "differing"),
    [
        (_THREE, (1,)),
        (_THREE, (2,)),
        (_THREE, (1, 2)),
        (_FOUR, (1,)),
        (_FOUR, (2,)),
        (_FOUR, (3,)),
        (_FOUR, (1, 3)),
        (_FOUR, (1, 2, 3)),
    ],
)
class TestMoreThanTwoScenarios:
    def test_each_scenario_that_differs_holds_one_member_and_no_other_does(
        self, weights: dict[str, float], differing: tuple[int, ...], tmp_path: Path
    ) -> None:
        # Arrange
        keys = list(weights)
        path = _write(_build_valley(weights, differing), tmp_path)

        # Act
        model = _import_file(path)

        # Assert
        assert _list_parameter_names(model, "Generator", "peaker") == sorted(
            f"marginal_cost[scenario={keys[position]}]" for position in differing
        )
        assert _list_parameter_names(model, "Load", "town") == sorted(
            ["p_set", *(f"p_set[scenario={keys[position]}]" for position in differing)]
        )
        assert _list_parameter_names(model, "Generator", "wind") == ["p_max_pu"]
        assert _list_parameter_names(model, "Link", "tie") == []
        peaker, town = _component(model, "Generator", "peaker"), _component(model, "Load", "town")
        assert peaker.metadata["marginal_cost"] == 70.0
        for position in differing:
            key = keys[position]
            assert peaker.find_value(f"marginal_cost[scenario={key}]") == _cost_at(
                position, len(keys)
            )
            np.testing.assert_array_equal(
                _held_series(town.find_value(f"p_set[scenario={key}]")),
                _town_at(position, len(keys)),
            )
        model.validate_dimensions()
        model.validate_members()

    def test_pypsa_reads_the_written_file_with_the_values_of_every_scenario(
        self, weights: dict[str, float], differing: tuple[int, ...], tmp_path: Path
    ) -> None:
        # Arrange
        model = _import_file(_write(_build_valley(weights, differing), tmp_path))

        # Act
        written = _read_back(model, tmp_path)

        # Assert
        assert written.scenario_weightings["weight"].to_dict() == weights
        _assert_equal_frames(written, pypsa.Network(str(tmp_path / "valley.nc")))

    def test_a_solved_file_holds_each_result_once_for_each_scenario(
        self, weights: dict[str, float], differing: tuple[int, ...], tmp_path: Path
    ) -> None:
        # Arrange
        path = _write(_solve(_build_valley(weights, differing)), tmp_path)

        # Act
        model = _import_file(path)

        # Assert
        names = [
            parameter.attribute
            for component in model.components
            for parameter in component.parameters
        ]
        assert [name for name in names if name.count("[") > 1] == []
        assert sorted(
            name
            for name in _list_parameter_names(model, "Generator", "wind")
            if "p_nom_opt" in name
        ) == sorted(f"p_nom_opt[scenario={key}]" for key in weights)
        _assert_equal_frames(_read_back(model, tmp_path), pypsa.Network(str(path)))


class TestTheWriter:
    def test_pypsa_reads_the_written_file_with_the_same_scenarios_and_values(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        source = _build_valley()
        model = _import_file(_write(source, tmp_path))

        # Act
        written = _read_back(model, tmp_path)

        # Assert
        assert written.scenario_weightings["weight"].to_dict() == _WEIGHTS
        _assert_equal_frames(written, pypsa.Network(str(tmp_path / "valley.nc")))

    def test_pypsa_reads_the_results_of_each_scenario_from_the_written_file(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        source = _solve(_build_valley())
        model = _import_file(_write(source, tmp_path))

        # Act
        written = _read_back(model, tmp_path)

        # Assert
        assert written.objective == pytest.approx(source.objective)
        _assert_equal_frames(written, pypsa.Network(str(tmp_path / "valley.nc")))
        assert written.generators.p_nom_opt[(_DRY, "peaker")] == pytest.approx(
            source.generators.p_nom_opt[(_DRY, "peaker")]
        )
        assert not written.generators_t.p.empty

    def test_the_written_file_solves_in_pypsa_to_the_objective_of_the_source(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        source = _build_valley()
        model = _import_file(_write(source, tmp_path))

        # Act
        written = _solve(_read_back(model, tmp_path))

        # Assert
        assert written.objective == pytest.approx(_solve(source).objective, rel=1e-9)

    def test_a_written_file_imports_again_to_the_same_network(self, tmp_path: Path) -> None:
        # Arrange
        model = _import_file(_write(_solve(_build_valley()), tmp_path))
        path = tmp_path / "again.nc"

        # Act
        PyPSANetCDF().write(model, path)
        again = _import_file(path)

        # Assert
        assert again.dimensions == model.dimensions
        assert again.metadata == model.metadata
        for component in model.components:
            other = _component(again, component.component_type, component.name)
            assert other.metadata == component.metadata, component.name
            assert [p.attribute for p in other.parameters] == [
                p.attribute for p in component.parameters
            ], component.name
            for parameter in component.parameters:
                np.testing.assert_allclose(
                    np.asarray(other.find_value(parameter.attribute)),
                    np.asarray(component.find_value(parameter.attribute)),
                    err_msg=f"{component.name}.{parameter.attribute}",
                )

    def test_a_curve_on_a_network_with_scenarios_is_refused_at_its_place(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        model = _import_file(_write(_build_valley(), tmp_path))
        curve = Parameter(
            attribute="marginal_cost",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 1.0),
            values=(10.0, 20.0),
        )
        _component(model, "Generator", "wind").set_parameter(curve)

        # Act
        with pytest.raises(UnwritableNetworkError) as refused:
            PyPSANetCDF().write(model, tmp_path / "curve.nc")

        # Assert
        (problem,) = refused.value.problems
        assert (problem.type, problem.location) == (
            "curve-with-stochastic-scenarios",
            "Generator.wind.marginal_cost",
        )
        assert "stochastic scenarios" in problem.message


def _build_two_plants(
    weights: dict[str, float] | None = None, availability: float | None = None
) -> NetworkModel:
    """A load of 12 that a plant of 10 at 50 per MWh and a backup at 1000 per MWh meet, in
    the stochastic scenarios "a" and "b" at 0.5 each unless ``weights`` names others.
    ``availability`` is the plain p_max_pu of the plant, PyPSA's default of 1 when it is
    not given."""
    network = pypsa.Network(name="plants")
    network.set_snapshots(pd.date_range("2031-01-01", periods=3, freq="h").to_list())
    network.add("Bus", "hub")
    network.add("Load", "works", bus="hub", p_set=12.0)
    network.add("Generator", "dear", bus="hub", p_nom=10.0, marginal_cost=50.0)
    if availability is not None:
        network.generators.loc["dear", "p_max_pu"] = availability
    network.add("Generator", "backup", bus="hub", p_nom=100.0, marginal_cost=1000.0)
    network.set_scenarios({"a": 0.5, "b": 0.5} if weights is None else weights)
    return import_pypsa_network(network, name="plants")


def _series(attribute: str, values: Sequence[float]) -> Parameter:
    return Parameter(attribute=attribute, values=np.array(values, dtype=float))


def _constant_member(attribute: str, value: float) -> Parameter:
    return Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


_AVAILABLE = [1.0, 1.0, 1.0]
_HALF = [0.5, 0.6, 0.7]
_FLAT_HALF = [0.5, 0.5, 0.5]
_BOTH = {"a": 0.5, "b": 0.5}
_ONE = {"a": 1.0}


@pytest.mark.parametrize(
    ("weights", "availability", "series", "expected"),
    [
        pytest.param(
            _BOTH,
            None,
            [_series("p_max_pu[scenario=a]", _HALF)],
            {"a": _HALF, "b": _AVAILABLE},
            id="a member of the first label and no plain series",
        ),
        pytest.param(
            _BOTH,
            None,
            [_series("p_max_pu[scenario=b]", _HALF)],
            {"a": _AVAILABLE, "b": _HALF},
            id="a member of a later label and no plain series",
        ),
        pytest.param(
            _BOTH,
            None,
            [_series("p_max_pu", _HALF), _series("p_max_pu[scenario=b]", _AVAILABLE)],
            {"a": _HALF, "b": _AVAILABLE},
            id="a plain series and a member equal to the default",
        ),
        pytest.param(
            _BOTH,
            None,
            [_series("p_max_pu", _AVAILABLE), _series("p_max_pu[scenario=b]", _HALF)],
            {"a": _AVAILABLE, "b": _HALF},
            id="a plain series equal to the default and a member",
        ),
        pytest.param(
            _BOTH,
            0.5,
            [
                _series("p_max_pu[scenario=a]", _AVAILABLE),
                _series("p_max_pu[scenario=b]", _AVAILABLE),
            ],
            {"a": _AVAILABLE, "b": _AVAILABLE},
            id="a plain constant and a series member equal to the default in every label",
        ),
        pytest.param(
            _BOTH,
            0.5,
            [
                _series("p_max_pu[scenario=a]", _AVAILABLE),
                _constant_member("p_max_pu[scenario=b]", 1.0),
            ],
            {"a": _AVAILABLE, "b": _AVAILABLE},
            id="a plain constant, a series member and a constant member equal to the default",
        ),
        pytest.param(
            _BOTH,
            0.5,
            [_series("p_max_pu[scenario=a]", _AVAILABLE)],
            {"a": _AVAILABLE, "b": _FLAT_HALF},
            id="a plain constant and a series member equal to the default in one label",
        ),
        pytest.param(
            _ONE,
            0.5,
            [_series("p_max_pu[scenario=a]", _AVAILABLE)],
            {"a": _AVAILABLE},
            id="one label, a plain constant and a series member equal to the default",
        ),
    ],
)
class TestASeriesEqualToTheDefaultInOneScenario:
    """PyPSA 1.4.0 leaves a column equal to the attribute's default out of a file, and
    reads the column back with no value where another scenario of the component has one."""

    @staticmethod
    def _build(
        weights: dict[str, float], availability: float | None, series: Sequence[Parameter]
    ) -> NetworkModel:
        model = _build_two_plants(weights, availability)
        for parameter in series:
            _component(model, "Generator", "dear").set_parameter(parameter, check_capability=False)
        return model

    def test_pypsa_reads_every_column_of_the_series_from_the_written_file(
        self,
        weights: dict[str, float],
        availability: float | None,
        series: Sequence[Parameter],
        expected: dict[str, list[float]],
        tmp_path: Path,
    ) -> None:
        # Act
        written = _read_back(self._build(weights, availability, series), tmp_path)

        # Assert
        held = written.get_switchable_as_dense("Generator", "p_max_pu")
        assert {scenario: held[(scenario, "dear")].tolist() for scenario in weights} == expected

    def test_pypsa_solves_the_written_file_to_the_objective_of_the_network(
        self,
        weights: dict[str, float],
        availability: float | None,
        series: Sequence[Parameter],
        expected: dict[str, list[float]],
        tmp_path: Path,
    ) -> None:
        # Arrange
        model = self._build(weights, availability, series)
        solved = _solve(build_pypsa_network(model))

        # Act
        written = _solve(_read_back(model, tmp_path))

        # Assert
        assert written.objective == pytest.approx(solved.objective, rel=1e-9)

    def test_the_written_file_imports_again_with_every_value_and_the_same_solve(
        self,
        weights: dict[str, float],
        availability: float | None,
        series: Sequence[Parameter],
        expected: dict[str, list[float]],
        tmp_path: Path,
    ) -> None:
        # Arrange
        model = self._build(weights, availability, series)
        path = tmp_path / "again.nc"
        PyPSANetCDF().write(model, path)

        # Act
        again = _import_file(path)

        # Assert
        for component in again.components:
            for parameter in component.parameters:
                assert not np.isnan(parameter.values).any(), (component.name, parameter.attribute)
        held = build_pypsa_network(again).get_switchable_as_dense("Generator", "p_max_pu")
        assert {scenario: held[(scenario, "dear")].tolist() for scenario in weights} == expected
        assert _solve(build_pypsa_network(again)).objective == pytest.approx(
            _solve(build_pypsa_network(model)).objective, rel=1e-9
        )


@pytest.mark.parametrize("source", ["memory", "file"])
@pytest.mark.parametrize(
    ("attribute", "value", "default"),
    [
        ("ramp_limit_up", 0.5, float("nan")),
        ("p_nom_max", 100.0, float("inf")),
        ("e_sum_min", 5.0, float("-inf")),
    ],
)
class TestANumberWhoseDefaultIsNotFinite:
    """The registry holds such a default as text."""

    @staticmethod
    def _build(attribute: str, value: float, position: int) -> pypsa.Network:
        network = _build_valley()
        scenario = list(network.scenarios)[position]
        network.generators.loc[(scenario, "wind"), attribute] = value
        return network

    @staticmethod
    def _import(network: pypsa.Network, source: str, tmp_path: Path) -> NetworkModel:
        if source == "file":
            return _import_file(_write(network, tmp_path))
        model = import_pypsa_network(network, name="imported")
        _assert_every_member_is_of_a_label(model)
        return model

    def test_set_in_the_first_scenario_alone_it_leaves_the_default_as_a_member(
        self, attribute: str, value: float, default: float, source: str, tmp_path: Path
    ) -> None:
        # Act
        model = self._import(self._build(attribute, value, 0), source, tmp_path)

        # Assert
        wind = _component(model, "Generator", "wind")
        assert wind.find_value(attribute) == value
        member = wind.find_value(f"{attribute}[scenario={_DRY_KEY}]")
        assert isinstance(member, float)
        np.testing.assert_equal(member, default)
        model.validate_dimensions()
        model.validate_members()

    def test_set_in_a_later_scenario_alone_it_is_a_member_over_the_default(
        self, attribute: str, value: float, default: float, source: str, tmp_path: Path
    ) -> None:
        # Act
        model = self._import(self._build(attribute, value, 1), source, tmp_path)

        # Assert
        wind = _component(model, "Generator", "wind")
        np.testing.assert_equal(wind.metadata.get(attribute, default), default)
        assert wind.find_value(f"{attribute}[scenario={_DRY_KEY}]") == value

    def test_pypsa_reads_the_written_file_with_the_value_of_each_scenario(
        self, attribute: str, value: float, default: float, source: str, tmp_path: Path
    ) -> None:
        # Arrange
        network = self._build(attribute, value, 0)
        model = self._import(network, source, tmp_path)

        # Act
        written = _read_back(model, tmp_path)

        # Assert
        np.testing.assert_equal(
            written.generators[attribute].to_dict(), network.generators[attribute].to_dict()
        )


@pytest.mark.parametrize("labels", [("a",), ("a", "b")])
def test_a_series_member_of_no_value_over_a_plain_constant_reads_back_and_solves_alike(
    labels: tuple[str, ...], tmp_path: Path
) -> None:
    """p_set has no default, so the member is a series of no value."""
    # Arrange
    model = _build_two_plants()
    dear = _component(model, "Generator", "dear")
    dear.set_parameter(
        Parameter(attribute="p_set", value_kind=ValueKind.CONSTANT, values=(4.0,)),
        check_capability=False,
    )
    for label in labels:
        dear.set_parameter(
            _series(f"p_set[scenario={label}]", [float("nan")] * 3), check_capability=False
        )
    solved = _solve(build_pypsa_network(model))

    # Act
    written = _read_back(model, tmp_path)

    # Assert
    np.testing.assert_array_equal(
        written.generators_t.p_set.reindex(columns=solved.generators_t.p_set.columns).to_numpy(),
        solved.generators_t.p_set.to_numpy(),
    )
    assert _solve(written).objective == pytest.approx(solved.objective, rel=1e-9)


@pytest.mark.parametrize(
    ("component_type", "added"),
    [
        ("Generator", {"bus": "hub", "p_nom": 10.0, "marginal_cost": 50.0}),
        ("Link", {"bus0": "far", "bus1": "hub", "p_nom": 10.0, "marginal_cost": 50.0}),
    ],
)
def test_a_series_pypsa_keeps_for_one_component_alone_is_written_for_every_component(
    component_type: str, added: dict[str, Any], tmp_path: Path
) -> None:
    """pypsa keeps the series variable for the component whose series differs from the
    default, and leaves out the one whose every column equals it."""
    # Arrange
    network = pypsa.Network(name="plants")
    network.set_snapshots(pd.date_range("2031-01-01", periods=2, freq="h").to_list())
    network.add("Bus", ["hub", "far"])
    network.add("Load", "works", bus="hub", p_set=12.0)
    network.add("Generator", "source", bus="far", p_nom=100.0)
    network.add("Generator", "backup", bus="hub", p_nom=100.0, marginal_cost=1000.0)
    network.add(component_type, ["first", "second"], **added)
    network.set_scenarios({"a": 0.5, "b": 0.5})
    model = import_pypsa_network(network, name="plants")
    first = _component(model, component_type, "first")
    first.set_parameter(_constant_member("p_max_pu", 0.5), check_capability=False)
    for label in ("a", "b"):
        first.set_parameter(
            _series(f"p_max_pu[scenario={label}]", [1.0, 1.0]), check_capability=False
        )
    _component(model, component_type, "second").set_parameter(
        _series("p_max_pu", [0.2, 0.8]), check_capability=False
    )
    solved = _solve(build_pypsa_network(model))

    # Act
    written = _read_back(model, tmp_path)

    # Assert
    held = written.get_switchable_as_dense(component_type, "p_max_pu")
    read: dict[Any, list[float]] = {
        column: held[column].tolist() for column in held.columns if column[1] in {"first", "second"}
    }
    assert read == {
        ("a", "first"): [1.0, 1.0],
        ("a", "second"): [0.2, 0.8],
        ("b", "first"): [1.0, 1.0],
        ("b", "second"): [0.2, 0.8],
    }
    assert _solve(written).objective == pytest.approx(solved.objective, rel=1e-9)
