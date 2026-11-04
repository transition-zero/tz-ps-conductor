"""A network exported by ``build_model_definition`` and read by ``calliope.read_dict`` must
hold the inputs Calliope itself would hold for the same model."""

from __future__ import annotations

import importlib.util
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pandas as pd
import pytest
import xarray as xr
import yaml
from tz_ps_calliope.export import CalliopeModelDefinition, SeriesKey, build_model_definition
from tz_ps_models import NetworkModel
from tz_ps_models.parameter import ValueKind
from tz_ps_testing.paths import BACKEND

from tz_ps_composer.dependencies import clear_dependencies
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

# Every fixture the reader accepts; bad_label is refused by design.
_IN_SCOPE = (
    "national_scale",
    "urban_scale",
    "custom_default",
    "shared_label",
    "varying_dimensions",
    "transmission_only_outputs",
)

_TIMESTEPS = [f"2005-01-01 {hour:02d}:00:00" for hour in range(4)]


@pytest.fixture(autouse=True)
def _release_the_ambient_dependencies() -> Iterator[None]:
    """A save opens the process warehouse under this test's home."""
    yield
    clear_dependencies()


def _build_series_frames(model: NetworkModel) -> dict[SeriesKey, pd.DataFrame]:
    """The network's series as the solver reads them from a handover: one frame per type
    and attribute, a column per component."""
    columns: dict[SeriesKey, dict[str, list[float]]] = {}
    for component in model.components:
        for parameter in component.parameters:
            if parameter.value_kind is ValueKind.SERIES:
                key = (component.component_type, parameter.attribute)
                columns.setdefault(key, {})[component.name] = [
                    float(value) for value in parameter.values
                ]
    return {key: pd.DataFrame(held, index=list(model.timesteps)) for key, held in columns.items()}


def _import(fixture: str) -> Network:
    return Network.load_network_file("calliope", FIXTURES / f"{fixture}.nc")


def _save_and_load(network: Network) -> Network:
    project = Project.create("round-trip")
    project.save_network(network, title="imported")
    return project.get_network(network.name)


def _export(network: Network) -> CalliopeModelDefinition:
    return build_model_definition(network.model, _build_series_frames(network.model))


def _read_inputs(exported: CalliopeModelDefinition, *, reverse: bool = False) -> xr.Dataset:
    import calliope.model

    definition = dict(exported.definition)
    if reverse:
        definition["data_tables"] = dict(reversed(definition["data_tables"].items()))
    with tempfile.TemporaryDirectory() as directory:
        for relative, content in exported.math_files.items():
            path = Path(directory) / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(yaml.safe_dump(dict(content)), encoding="utf-8")
        model = calliope.model.read_dict(
            definition, data_table_dfs=exported.data_tables, definition_path=directory
        )
    inputs: xr.Dataset = model.inputs
    return inputs


def _read_original(fixture: str) -> xr.Dataset:
    import calliope.model

    inputs: xr.Dataset = calliope.model.read_netcdf(FIXTURES / f"{fixture}.nc").inputs
    return inputs


def _list_differences(expected: xr.Dataset, actual: xr.Dataset) -> list[str]:
    """Both broadcast to one shape, and a value at an inactive node-tech pair ignored,
    because Calliope never reads one."""
    active = expected["active"].astype(bool)
    differences = []
    for name in sorted({*map(str, expected.data_vars), *map(str, actual.data_vars)}):
        if name not in expected or name not in actual:
            differences.append(f"{name}: only in {'expected' if name in expected else 'actual'}")
            continue
        left, right = xr.broadcast(expected[name], actual[name])
        if "nodes" in left.dims and "techs" in left.dims:
            left, right = left.where(active), right.where(active)
        if not bool(((left == right) | (left.isnull() & right.isnull())).all()):
            differences.append(f"{name}: differs")
    return differences


@pytest.mark.parametrize(
    ("fixture", "saved"),
    [
        ("national_scale", False),
        ("national_scale", True),
        ("urban_scale", False),
        ("urban_scale", True),
        ("custom_default", True),
        ("shared_label", True),
        ("varying_dimensions", True),
        ("transmission_only_outputs", True),
    ],
)
def test_inputs_equal_after_broadcasting(fixture: str, saved: bool) -> None:
    network = _import(fixture)
    if saved:
        network = _save_and_load(network)

    rebuilt = _read_inputs(_export(network))

    assert _list_differences(_read_original(fixture), rebuilt) == []


def _list_rows(exported: CalliopeModelDefinition) -> Iterator[tuple[str, dict[str, str], str]]:
    """Each row as the input it sets, the labels it sets it at, and its table. A row
    names fewer dimensions than the input has when Calliope broadcasts it over the rest."""
    for table_name, entry in exported.definition["data_tables"].items():
        table = exported.data_tables[table_name]
        keys = table.columns if "columns" in entry else table.index
        for key in keys:
            values = key if isinstance(key, tuple) else (key,)
            labels = {str(name): str(value) for name, value in zip(keys.names, values, strict=True)}
            yield labels.pop("inputs"), labels, str(table_name)


def _overlap(first: dict[str, str], second: dict[str, str]) -> bool:
    return all(first[dimension] == second[dimension] for dimension in first.keys() & second)


def _list_shared_coordinates(exported: CalliopeModelDefinition) -> list[str]:
    by_input: dict[str, list[tuple[dict[str, str], str]]] = {}
    for name, labels, table in _list_rows(exported):
        by_input.setdefault(name, []).append((labels, table))
    return [
        f"{name} at {first} in {first_table} and {second} in {second_table}"
        for name, rows in by_input.items()
        for index, (first, first_table) in enumerate(rows)
        for second, second_table in rows[index + 1 :]
        if _overlap(first, second)
    ]


@pytest.mark.parametrize("fixture", [*_IN_SCOPE, "node_override"])
def test_no_two_tables_set_one_coordinate(fixture: str) -> None:
    if fixture == "node_override":
        network = _build_override({"flow_cap_max": 100.0}, {"flow_cap_max": 50.0})
    else:
        network = _import(fixture)

    exported = _export(network)

    assert _list_shared_coordinates(exported) == []
    assert any(True for _ in _list_rows(exported))


@pytest.mark.parametrize("fixture", _IN_SCOPE)
def test_shuffling_table_order_leaves_inputs_unchanged(fixture: str) -> None:
    exported = _export(_import(fixture))

    assert _list_differences(_read_inputs(exported), _read_inputs(exported, reverse=True)) == []


def _build_override(tech_value: dict[str, float], node_value: dict[str, float]) -> Network:
    """ccgt active at region1 and region2, with a demand at region1 so Calliope has a
    time-varying input to build on."""
    network = Network("override", "calliope")
    network.set_timesteps(_TIMESTEPS)
    network.add_component("Global", "global")
    network.add_component("Node", "region1")
    network.add_component("Node", "region2")
    carriers = {"carrier_out[carriers=power]": True, "carrier_out[carriers=heat]": True}
    network.add_component("Tech", "ccgt", base_tech="supply", **carriers, **tech_value)
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{"carrier_in[carriers=power]": True}
    )
    network.add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1", **node_value)
    network.add_component("TechNode", "ccgt@region2", tech="ccgt", node="region2")
    network.add_component(
        "TechNode",
        "demand_power@region1",
        tech="demand_power",
        node="region1",
        sink_use_equals=[10.0, 20.0, 30.0, 40.0],
    )
    network.validate()
    return network


def _read_flow_cap_max(inputs: xr.Dataset, node: str) -> dict[str, float]:
    held = inputs["flow_cap_max"].sel(nodes=node, techs="ccgt")
    if "carriers" not in held.dims:
        return {"": float(held)}
    return {str(carrier): float(value) for carrier, value in held.to_series().dropna().items()}


@pytest.mark.parametrize(
    ("tech_value", "node_value", "reverse", "region1", "region2"),
    [
        ({"flow_cap_max": 100.0}, {"flow_cap_max": 50.0}, False, {"": 50.0}, {"": 100.0}),
        ({"flow_cap_max": 100.0}, {"flow_cap_max": 50.0}, True, {"": 50.0}, {"": 100.0}),
        (
            {"flow_cap_max[carriers=power]": 100.0},
            {"flow_cap_max[carriers=heat]": 50.0},
            True,
            {"heat": 50.0, "power": 100.0},
            {"power": 100.0},
        ),
    ],
)
def test_a_node_override_exports_in_either_table_order(
    tech_value: dict[str, float],
    node_value: dict[str, float],
    reverse: bool,
    region1: dict[str, float],
    region2: dict[str, float],
) -> None:
    exported = _export(_build_override(tech_value, node_value))

    inputs = _read_inputs(exported, reverse=reverse)

    assert _read_flow_cap_max(inputs, "region1") == region1
    assert _read_flow_cap_max(inputs, "region2") == region2
