from __future__ import annotations

from pathlib import Path
from typing import Any, get_args

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_models import (
    ComponentKey,
    Framework,
    NetworkFileWarning,
    NetworkModel,
    NetworkStatus,
    ValueKind,
)
from tz_ps_models.values import MetadataValue
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_reader_support import open_dataset

_HOURS = ("2024-01-01 00:00:00", "2024-01-01 01:00:00", "2024-01-01 02:00:00")
_CONSTRAINT = {
    "name": "gas_cap",
    "expression": "sum(Generator.p_nom) <= 3000",
    "description": "At most 3 GW of gas.",
}


def _build_document(timesteps: tuple[str, ...] = _HOURS) -> dict[str, Any]:
    """One bus, a load that varies by hour, and a gas generator under one constraint."""
    return {
        "name": "island",
        "framework_name": FRAMEWORK_NAME,
        "timesteps": timesteps,
        "constraints": [_CONSTRAINT],
        "components": [
            {"component_type": "Bus", "name": "zone"},
            {
                "component_type": "Load",
                "name": "demand",
                "bus": "zone",
                "p_set": [100.0, 200.0, 150.0],
            },
            {
                "component_type": "Generator",
                "name": "gas",
                "bus": "zone",
                "p_nom": 2000.0,
                "marginal_cost": 40.0,
            },
        ],
    }


def _build_document_without_series(timesteps: tuple[str, ...]) -> dict[str, Any]:
    document = _build_document(timesteps)
    document["components"][1]["p_set"] = 150.0
    return document


def _build_solved_document() -> dict[str, Any]:
    """The island as a solve leaves it: each output a parameter, and the objective in the
    metadata."""
    return {
        **_build_document(),
        "status": "succeeded",
        "metadata": {"objective": 18000.0, "objective_constant": 500.0},
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": "gas",
                "attribute": "p_nom_opt",
                "value_kind": "constant",
                "values": [2000.0],
            },
            {
                "component_type": "Generator",
                "component_name": "gas",
                "attribute": "p",
                "value_kind": "series",
                "values": [100.0, 200.0, 150.0],
            },
        ],
    }


def _write(document: dict[str, Any], path: Path) -> pypsa.Network:
    PyPSANetCDF().write(NetworkModel.model_validate(document), path)
    return pypsa.Network(path)


def _import_again(path: Path) -> NetworkModel:
    return Framework.get(FRAMEWORK_NAME).import_network(PyPSANetCDF().read(path))


def test_the_written_file_opens_in_pypsa_with_each_component_and_input(tmp_path: Path) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.name == "island"
    assert list(opened.buses.index) == ["zone"]
    assert list(opened.loads.index) == ["demand"]
    assert (opened.generators.at["gas", "bus"], opened.generators.at["gas", "p_nom"]) == (
        "zone",
        2000.0,
    )


def test_the_written_file_holds_each_series(tmp_path: Path) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.loads_t.p_set["demand"].tolist() == [100.0, 200.0, 150.0]


def test_the_written_file_holds_the_timesteps_as_dates_when_each_is_a_date_and_time(
    tmp_path: Path,
) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.snapshots.equals(pd.DatetimeIndex(_HOURS))


@pytest.mark.parametrize(
    "timesteps",
    [
        pytest.param(("h0", "h1", "h2"), id="labels"),
        pytest.param(("2030", "2040", "2050"), id="years"),
        pytest.param(("2024-01-01", "2024-01-02", "2024-01-03"), id="days"),
        pytest.param(("2024-01-01 00:00:00", "2024-01-01 01:00:00", "h2"), id="one is not a date"),
        pytest.param(
            (
                "2024-01-01 00:00:00+00:00",
                "2024-01-01 01:00:00+00:00",
                "2024-01-01 02:00:00+00:00",
            ),
            id="with a zone",
        ),
        pytest.param(("2024-01-01 00:00", "2024-13-01 00:00", "2024-01-02 00:00"), id="month 13"),
        pytest.param(
            ("2024-01-01T00:00:00", "2024-01-01T01:00:00", "2024-01-01T02:00:00"), id="with a T"
        ),
        pytest.param(("2024-01-01 00:00", "2024-01-01 01:00", "2024-01-01 02:00"), id="no seconds"),
        pytest.param(
            ("2024-01-01T00:00", "2024-01-01 00:00:00", "2024-01-01 01:00:00"),
            id="two name one time",
        ),
    ],
)
def test_the_written_file_holds_the_timesteps_as_text_when_one_would_not_import_as_the_same_text(
    tmp_path: Path, timesteps: tuple[str, ...]
) -> None:
    opened = _write(_build_document(timesteps), tmp_path / "island.nc")

    assert opened.snapshots.tolist() == list(timesteps)


def test_the_written_file_holds_the_constraints_where_an_import_reads_them(
    tmp_path: Path,
) -> None:
    opened = _write(_build_document(), tmp_path / "island.nc")

    assert opened.meta == {"conductor": {"constraints": [_CONSTRAINT]}}


def test_the_written_file_holds_every_variable_uncompressed(tmp_path: Path) -> None:
    # pypsa compresses with zlib level 4 when the caller names no compression.
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document()), path)

    with open_dataset(path) as dataset:
        compressed = [name for name in dataset.variables if dataset[name].encoding.get("zlib")]

    assert compressed == []


def test_a_solved_versions_file_holds_its_outputs_and_objective(tmp_path: Path) -> None:
    opened = _write(_build_solved_document(), tmp_path / "island.nc")

    assert opened.generators.at["gas", "p_nom_opt"] == 2000.0
    assert opened.generators_t.p["gas"].tolist() == [100.0, 200.0, 150.0]
    assert (opened.objective, opened.objective_constant) == (18000.0, 500.0)


def test_a_new_import_of_the_file_gives_the_same_inputs_and_constraints(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document()), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported == NetworkModel.model_validate(_build_document())


@pytest.mark.parametrize(
    "timesteps",
    [
        pytest.param(_HOURS, id="dates"),
        pytest.param(
            (
                "2024-01-01 00:00:00.500000",
                "2024-01-01 01:00:00.500000",
                "2024-01-01 02:00:00.500000",
            ),
            id="dates with a fraction",
        ),
        pytest.param(
            ("2024-01-01T00:00:00", "2024-01-01T01:00:00", "2024-01-01T02:00:00"), id="with a T"
        ),
        pytest.param(("2024-01-01 00:00", "2024-01-01 01:00", "2024-01-01 02:00"), id="no seconds"),
        pytest.param(
            ("2024-01-01 00:00:00.5", "2024-01-01 01:00:00.5", "2024-01-01 02:00:00.5"),
            id="a short fraction",
        ),
        pytest.param(("h0", "h1", "h2"), id="labels"),
        pytest.param(("2030", "2040", "2050"), id="years"),
    ],
)
def test_a_new_import_of_the_file_gives_back_each_timestep_as_written(
    tmp_path: Path, timesteps: tuple[str, ...]
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document(timesteps)), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps == timesteps


@pytest.mark.parametrize(
    "timesteps",
    [pytest.param((), id="no timesteps"), pytest.param(("now",), id="one timestep named now")],
)
def test_a_new_import_of_the_file_of_a_network_without_series_gives_the_same_timesteps(
    tmp_path: Path, timesteps: tuple[str, ...], caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    document = _build_document_without_series(timesteps)
    PyPSANetCDF().write(NetworkModel.model_validate(document), path)

    # Act
    with caplog.at_level("WARNING"):
        imported = _import_again(path)

    # Assert
    assert imported == NetworkModel.model_validate(document)
    assert [
        warning
        for record in caplog.records
        if (warning := NetworkFileWarning.find_in_log_record(record)) is not None
    ] == []


_UNMAPPED = {"tags": '"oid"=>"33729"', "x_coord": 7.5, "era": 3, "under_construction": True}
"""One value of each type ``unmapped`` can hold, on one bus of two.

A netCDF variable holds one dtype and no per-row "unset", so a value one component of a
type carries and another does not is the case a bare column cannot give back. The writer
therefore leaves ``unmapped`` out, which ``TestWhatAFileDoesNotGiveBack`` pins.
"""

_DERIVED_VALUE = {
    "name": "gas_capacity",
    "expression": "sum(Generator.p_nom)",
    "unit": "MW",
    "description": "How much gas the island can run.",
}

_DESCRIPTION = "An island grid, written to a file and read back."

_MINIMAL_BY_COMPONENT_TYPE: dict[str, dict[str, Any]] = {
    "Bus": {"name": "far"},
    "Carrier": {"name": "gas", "co2_emissions": 0.2, "nice_name": "Gas"},
    "GlobalConstraint": {"name": "co2", "constant": 1000.0, "sense": "<="},
    "Line": {"name": "ac", "bus0": "zone", "bus1": "far", "x": 0.1, "r": 0.01},
    "LineType": {"name": "ohl", "r_per_length": 0.1, "x_per_length": 0.3, "f_nom": 60.0},
    "Link": {"name": "wire", "bus0": "zone", "bus1": "far", "p_nom": 500.0},
    "Process": {"name": "burner", "bus0": "zone", "bus1": "far", "p_nom": 10.0},
    "Shape": {"name": "outline", "geometry": "POINT (0 0)", "type": "bus"},
    "ShuntImpedance": {"name": "shunt", "bus": "zone", "g": 0.1},
    "StorageUnit": {"name": "batt", "bus": "zone", "p_nom": 50.0},
    "Store": {"name": "tank", "bus": "zone", "e_nom": 100.0},
    "Transformer": {"name": "tx", "bus0": "zone", "bus1": "far", "s_nom": 100.0},
    "TransformerType": {
        "name": "tx_type",
        "f_nom": 60.0,
        "s_nom": 100.0,
        "v_nom_0": 400.0,
        "v_nom_1": 132.0,
    },
}
"""One component of each type the registry declares that the island does not already hold.

Each value differs from the attribute's default, because a column whose value is the
default reads back as unset.
"""

_VALUE_TYPES = frozenset(get_args(MetadataValue))
"""Every type a component's attribute or unmapped value can hold."""

_VALUE_KINDS_A_FILE_DOES_NOT_GIVE_BACK = frozenset({ValueKind.CONSTANT})
"""A file holds one number for a component's attribute and no mark of how it was set, so a
constant parameter comes back as the attribute's own value."""

_NETWORK_FIELDS_THE_WHOLE_DOCUMENT_LEAVES_OUT = frozenset(
    {
        "project_name",  # a file is in no project, so an import puts the network where asked
        "status",  # nobody solved this network, so it reports the default status
        "metadata",  # the objective sits here, and this network has none
        "dimensions",  # the writer carries no dimension yet, so a file gives none back
    }
)


def _build_whole_document() -> dict[str, Any]:
    """The island carrying one of everything a file can give back."""
    return {
        "name": "island",
        "framework_name": FRAMEWORK_NAME,
        "description": _DESCRIPTION,
        "timesteps": _HOURS,
        "snapshot_weightings": {"objective": [2.0, 1.0, 1.0]},
        "constraints": [_CONSTRAINT],
        "derived_values": [_DERIVED_VALUE],
        "components": [
            {"component_type": "Bus", "name": "zone", "v_nom": 400.0, "unmapped": _UNMAPPED},
            {
                "component_type": "Load",
                "name": "demand",
                "bus": "zone",
                "p_set": [100.0, 200.0, 150.0],
            },
            # A series-capable attribute set to one number, which the file holds as a column.
            {"component_type": "Load", "name": "steady", "bus": "zone", "p_set": 150.0},
            {
                "component_type": "Generator",
                "name": "gas",
                "bus": "zone",
                "carrier": "gas",
                "p_nom": 2000.0,
                "marginal_cost": 40.0,
                "build_year": 2030,
                "p_nom_extendable": True,
                "p_max_pu": [0.9, float("nan"), 1.0],
            },
            {
                "component_type": "Generator",
                "name": "curved",
                "bus": "zone",
                "p_nom": 100.0,
                "marginal_cost": {0.0: 10.0, 0.5: 20.0, 1.0: 40.0},
            },
            *(
                {"component_type": component_type, **fields}
                for component_type, fields in _MINIMAL_BY_COMPONENT_TYPE.items()
            ),
        ],
    }


def _build_whole_document_without_unmapped() -> dict[str, Any]:
    document = _build_whole_document()
    document["components"] = [
        {name: value for name, value in component.items() if name != "unmapped"}
        for component in document["components"]
    ]
    return document


def _write_the_whole_network(tmp_path: Path) -> NetworkModel:
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_whole_document()), path)
    return _import_again(path)


def _find_unmapped(model: NetworkModel, component_type: str, name: str) -> dict[str, Any]:
    component = model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    return dict(component.unmapped)


class TestTheWholeDocumentCoversTheModel:
    """Each test fails when the model grows a field, a value kind or a component type that
    the round trip below would then not read."""

    def test_it_holds_a_component_of_every_declared_type(self) -> None:
        model = NetworkModel.model_validate(_build_whole_document())

        held = {component.component_type for component in model.components}

        assert held == {declared.name for declared in Framework.get(FRAMEWORK_NAME).component_types}

    def test_it_holds_every_value_kind_a_file_gives_back(self) -> None:
        model = NetworkModel.model_validate(_build_whole_document())

        held = {
            parameter.value_kind
            for component in model.components
            for parameter in component.parameters
        }

        assert held == set(ValueKind) - _VALUE_KINDS_A_FILE_DOES_NOT_GIVE_BACK

    def test_it_holds_an_attribute_of_every_value_type(self) -> None:
        model = NetworkModel.model_validate(_build_whole_document())

        held = {
            type(value) for component in model.components for value in component.metadata.values()
        }

        assert held == _VALUE_TYPES

    def test_it_holds_an_unmapped_value_of_every_value_type(self) -> None:
        model = NetworkModel.model_validate(_build_whole_document())

        held = {
            type(value) for component in model.components for value in component.unmapped.values()
        }

        assert held == _VALUE_TYPES

    def test_it_sets_every_network_field_but_those_a_file_leaves_out(self) -> None:
        model = NetworkModel.model_validate(_build_whole_document())

        left_out = set(NetworkModel.model_fields) - model.model_fields_set

        assert left_out == _NETWORK_FIELDS_THE_WHOLE_DOCUMENT_LEAVES_OUT


class TestTheRoundTripGivesTheWholeNetworkBack:
    def test_the_imported_network_is_the_network_that_was_written_less_the_unmapped_values(
        self, tmp_path: Path
    ) -> None:
        imported = _write_the_whole_network(tmp_path)

        assert imported == NetworkModel.model_validate(_build_whole_document_without_unmapped())

    def test_the_description_comes_back(self, tmp_path: Path) -> None:
        imported = _write_the_whole_network(tmp_path)

        assert imported.description == _DESCRIPTION

    def test_the_derived_values_come_back(self, tmp_path: Path) -> None:
        imported = _write_the_whole_network(tmp_path)

        assert [value.model_dump() for value in imported.derived_values] == [_DERIVED_VALUE]


def _import_the_solved_network(tmp_path: Path) -> NetworkModel:
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_solved_document()), path)
    return _import_again(path)


class TestASolvedFileComesBackSolved:
    def test_the_status_comes_back(self, tmp_path: Path) -> None:
        imported = _import_the_solved_network(tmp_path)

        assert imported.status is NetworkStatus.SUCCEEDED

    def test_the_objective_comes_back(self, tmp_path: Path) -> None:
        imported = _import_the_solved_network(tmp_path)

        assert imported.metadata == {"objective": 18000.0, "objective_constant": 500.0}

    def test_each_output_comes_back_as_a_result(self, tmp_path: Path) -> None:
        imported = _import_the_solved_network(tmp_path)

        gas = imported.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert gas is not None
        held = {parameter.attribute: list(parameter.values) for parameter in gas.parameters}
        assert held["p_nom_opt"] == [2000.0]
        assert held["p"] == [100.0, 200.0, 150.0]

    def test_clearing_the_results_leaves_the_network_that_was_written(self, tmp_path: Path) -> None:
        imported = _import_the_solved_network(tmp_path)

        imported.clear_results()

        assert imported == NetworkModel.model_validate(_build_document())


class TestWhatAFileDoesNotGiveBack:
    """An attribute left at its framework's default is written as that default, so a file
    cannot say whether a person set it."""

    def test_an_unmapped_value_does_not_come_back(self, tmp_path: Path) -> None:
        imported = _write_the_whole_network(tmp_path)

        assert _find_unmapped(imported, "Bus", "zone") == {}

    def test_a_component_that_set_no_unmapped_value_gains_none(self, tmp_path: Path) -> None:
        imported = _write_the_whole_network(tmp_path)

        assert _find_unmapped(imported, "Bus", "far") == {}

    def test_the_project_name_does_not_come_back(self, tmp_path: Path) -> None:
        path = tmp_path / "island.nc"
        document = {**_build_whole_document(), "project_name": "demo"}
        PyPSANetCDF().write(NetworkModel.model_validate(document), path)

        assert _import_again(path).project_name == ""

    def test_a_constant_parameter_comes_back_as_the_attributes_value(self, tmp_path: Path) -> None:
        path = tmp_path / "island.nc"
        document = {
            **_build_document(),
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "gas",
                    "attribute": "p_max_pu",
                    "value_kind": "constant",
                    "values": [0.8],
                }
            ],
        }
        PyPSANetCDF().write(NetworkModel.model_validate(document), path)

        gas = _import_again(path).find_component(
            ComponentKey(name="gas", component_type="Generator")
        )
        assert gas is not None
        assert gas.metadata["p_max_pu"] == 0.8
        assert list(gas.parameters) == []

    def test_an_attribute_set_to_its_frameworks_default_does_not_come_back_as_set(
        self, tmp_path: Path
    ) -> None:
        path = tmp_path / "island.nc"
        document = _build_document()
        document["components"][2]["p_nom_min"] = 0.0
        PyPSANetCDF().write(NetworkModel.model_validate(document), path)

        gas = _import_again(path).find_component(
            ComponentKey(name="gas", component_type="Generator")
        )
        assert gas is not None
        assert "p_nom_min" not in gas.metadata


def test_a_new_import_reads_the_snapshot_a_person_set_in_the_file_of_a_network_without_timesteps(
    tmp_path: Path,
) -> None:
    # Arrange
    path = tmp_path / "island.nc"
    PyPSANetCDF().write(NetworkModel.model_validate(_build_document_without_series(())), path)
    edited = pypsa.Network(path)
    edited.set_snapshots(["2030"])
    edited.loads_t.p_set["demand"] = [175.0]
    edited.export_to_netcdf(str(path))

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps == ("2030",)
    demand = imported.find_component(ComponentKey(name="demand", component_type="Load"))
    assert demand is not None
    assert demand.find_value("p_set") == 175.0
