from __future__ import annotations

import json
import math
from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
from tz_ps_models import ComponentModel, SeriesSupport
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.registry import read_registry_version

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network

# Distinct per attribute, so a check that reads the wrong attribute fails.
_SERIES_BY_ATTRIBUTE = {
    "p_max_pu": [0.1, 0.5, 0.9],
    "marginal_cost": [10.0, 20.0, 30.0],
    "phase_shift": [1.0, 2.0, 3.0],
}


def _build_three_hourly() -> pypsa.Network:
    network = pypsa.Network(name="PyPSA Series")
    network.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "zone_1")
    return network


def _add_generator(network: pypsa.Network, name: str, **attributes: Any) -> None:
    # `add` names each attribute as a parameter, so a str-keyed mapping cannot be splatted
    # into it through its typed signature.
    add: Any = network.add
    add("Generator", name, bus="zone_1", p_nom=100, **attributes)


def _import(network: pypsa.Network) -> Network:
    return Network.import_network(FRAMEWORK_NAME, network)


def _find_series(network: Network, component_type: str, name: str, attribute: str) -> Any:
    component = network.find_component(component_type, name)
    assert component is not None
    parameter = component.find_parameter(attribute)
    return None if parameter is None else parameter.values


def _list_series_attributes(network: Network, component_type: str, name: str) -> list[str]:
    component = network.find_component(component_type, name)
    assert component is not None
    return [parameter.attribute for parameter in component.parameters]


def _list_messages(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records]


def test_a_series_is_imported_with_the_snapshots() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", p_max_pu=_SERIES_BY_ATTRIBUTE["p_max_pu"])

    # Act
    imported = _import(source)

    # Assert
    assert imported.timesteps == tuple(str(snapshot) for snapshot in source.snapshots)
    held = _find_series(imported, "Generator", "solar", "p_max_pu")
    assert normalise_held_value(held) == tuple(_SERIES_BY_ATTRIBUTE["p_max_pu"])
    assert _list_series_attributes(imported, "Generator", "solar") == ["p_max_pu"]


def test_the_single_snapshot_of_a_network_with_no_series_is_imported_as_it_is() -> None:
    # Act
    imported = _import(pypsa.Network(name="static"))

    # Assert
    assert imported.timesteps == ("now",)
    assert imported.list_components("Generator") == []


@pytest.mark.parametrize(("attribute", "value"), [("p_max_pu", 0.8), ("marginal_cost", 42.0)])
def test_a_component_with_a_single_value_keeps_it_beside_one_with_a_series(
    attribute: str, value: float
) -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", **{attribute: _SERIES_BY_ATTRIBUTE[attribute]})
    _add_generator(source, "wind", **{attribute: value})

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "Generator", "solar", attribute)
    assert normalise_held_value(held) == tuple(_SERIES_BY_ATTRIBUTE[attribute])
    assert _list_series_attributes(imported, "Generator", "wind") == []
    wind = imported.find_component("Generator", "wind")
    assert wind is not None
    assert wind.metadata[attribute] == value


def test_a_solved_output_series_is_not_imported() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", p_max_pu=_SERIES_BY_ATTRIBUTE["p_max_pu"])
    source.generators_t["p"] = pd.DataFrame({"solar": [10.0, 50.0, 90.0]}, index=source.snapshots)

    # Act
    imported = _import(source)

    # Assert
    assert _list_series_attributes(imported, "Generator", "solar") == ["p_max_pu"]


def test_a_non_finite_series_survives_a_dump_and_a_parse() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", p_max_pu=[math.nan, math.inf, -math.inf])
    imported = _import(source)

    # Act
    dumped = imported.model.model_dump(mode="json")
    restored = Network.parse_model(dumped)

    # Assert
    assert restored == imported
    (values,) = (
        parameter["values"]
        for parameter in dumped["parameters"]
        if (parameter["component_name"], parameter["attribute"]) == ("solar", "p_max_pu")
    )
    assert values == ["NaN", "Infinity", "-Infinity"]
    for network in (imported, restored):
        held = _find_series(network, "Generator", "solar", "p_max_pu")
        np.testing.assert_array_equal(held, [math.nan, math.inf, -math.inf])
    json.dumps(dumped, allow_nan=False)


def test_a_transformers_phase_shift_varies_over_time() -> None:
    # Arrange
    source = _build_three_hourly()
    source.add("Bus", "zone_2")
    # A transformer needs an impedance or a standard type before PyPSA takes it.
    add: Any = source.add
    add(
        "Transformer",
        "tx",
        bus0="zone_1",
        bus1="zone_2",
        x=0.1,
        phase_shift=_SERIES_BY_ATTRIBUTE["phase_shift"],
    )

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "Transformer", "tx", "phase_shift")
    assert normalise_held_value(held) == tuple(_SERIES_BY_ATTRIBUTE["phase_shift"])


@pytest.mark.parametrize(
    ("component_type", "attribute", "takes_a_series"),
    [
        ("Generator", "p_max_pu", True),
        ("Generator", "marginal_cost", True),
        ("Generator", "p_nom", False),
        ("Bus", "v_mag_pu_set", True),
        ("Bus", "v_nom", False),
        ("Transformer", "phase_shift", True),
        ("TransformerType", "phase_shift", False),
        ("Generator", "p", False),
    ],
)
def test_each_component_type_declares_which_attributes_take_a_series(
    component_type: str, attribute: str, *, takes_a_series: bool
) -> None:
    # Act
    declared = Network(name="vocabulary", framework=FRAMEWORK_NAME).framework.get_component_type(
        component_type
    )

    # Assert
    # An attribute the type does not declare at all is also absent from series_fields, so
    # the declaration is checked first.
    assert any(parameter.name == attribute for parameter in declared.parameter_types)
    assert (attribute in declared.series_fields) is takes_a_series


def test_a_solved_output_is_declared_one_value_per_snapshot() -> None:
    # Act
    declared = Network(name="vocabulary", framework=FRAMEWORK_NAME).framework.get_component_type(
        "Generator"
    )

    # Assert
    assert declared.is_output_attribute("p")
    (parameter,) = (parameter for parameter in declared.parameter_types if parameter.name == "p")
    assert parameter.series_support is SeriesSupport.REQUIRED


def test_removing_a_series_set_over_a_single_value_leaves_the_attribute_unset() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", p_max_pu=0.5)
    source.generators_t["p_max_pu"]["solar"] = _SERIES_BY_ATTRIBUTE["p_max_pu"]
    imported = _import(source)
    solar = imported.find_component("Generator", "solar")
    assert solar is not None
    assert normalise_held_value(solar.find_parameter("p_max_pu").values) == tuple(  # type: ignore[union-attr]
        _SERIES_BY_ATTRIBUTE["p_max_pu"]
    )

    # Act
    solar.remove_parameter("p_max_pu")

    # Assert
    assert solar.find_value("p_max_pu") is None


def _reverse(snapshots: pd.DatetimeIndex) -> pd.Index:
    return snapshots[::-1]


def _add_one_more(snapshots: pd.DatetimeIndex) -> pd.Index:
    return snapshots.append(pd.DatetimeIndex([snapshots[-1] + (snapshots[1] - snapshots[0])]))


@pytest.mark.parametrize(
    ("build_index", "values"),
    [
        (lambda snapshots: pd.Index([f"alt_{i}" for i in range(len(snapshots))]), [0.1, 0.2, 0.3]),
        (_reverse, [0.1, 0.2, 0.3]),
        (lambda snapshots: snapshots[:2], [0.1, 0.2]),
        (_add_one_more, [0.1, 0.2, 0.3, 0.4]),
    ],
    ids=["other names", "reordered", "two of the three", "one more"],
)
def test_a_series_whose_index_is_not_the_snapshots_fails_the_import_as_misaligned(
    build_index: Any, values: list[float]
) -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar")
    generators_t: Any = source.generators_t
    generators_t["p_max_pu"] = pd.DataFrame({"solar": values}, index=build_index(source.snapshots))

    # Act / Assert
    with pytest.raises(ValueError, match="misaligned"):
        _import(source)


def test_a_series_naming_a_component_not_held_fails_the_import() -> None:
    # Arrange
    source = _build_three_hourly()
    # A generator group with no rows is skipped whole, so one real generator keeps it.
    _add_generator(source, "present")
    generators_t: Any = source.generators_t
    generators_t["p_max_pu"]["ghost"] = _SERIES_BY_ATTRIBUTE["p_max_pu"]

    # Act / Assert
    with pytest.raises(ValueError, match="no component"):
        _import(source)


def test_a_series_for_a_row_with_no_name_does_not_fail_the_import() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", p_max_pu=_SERIES_BY_ATTRIBUTE["p_max_pu"])
    # PyPSA writes a row with an empty name as its placeholder for "unset".
    _add_generator(source, "", p_max_pu=_SERIES_BY_ATTRIBUTE["p_max_pu"])

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "Generator", "solar", "p_max_pu")
    assert normalise_held_value(held) == tuple(_SERIES_BY_ATTRIBUTE["p_max_pu"])
    assert imported.find_component("Generator", "") is None


def _add_typed_group(network: pypsa.Network, type_name: str, name: str) -> None:
    """A pypsa.Network builds only the types it knows, so a type it does not know, or one
    spelt in another case, goes in as a group of the shape the import reads."""
    network.components[f"_alien_{type_name}_{name}"] = SimpleNamespace(
        name=type_name,
        empty=False,
        static=pd.DataFrame.from_dict({name: {"bus": "zone_1"}}, orient="index"),
        dynamic={
            "p_max_pu": pd.DataFrame(
                {name: _SERIES_BY_ATTRIBUTE["p_max_pu"]}, index=network.snapshots
            )
        },
        defaults=pd.DataFrame({"default": {"bus": ""}}),
    )


def test_a_type_the_registry_does_not_know_imports_without_its_series_and_reports_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    source = _build_three_hourly()
    _add_typed_group(source, "FutureThing", "widget")

    # Act
    imported = _import(source)

    # Assert
    widget = imported.find_component("FutureThing", "widget")
    assert widget is not None
    assert type(widget) is ComponentModel
    assert _list_series_attributes(imported, "FutureThing", "widget") == []
    reported = " ".join(_list_messages(caplog))
    assert "FutureThing" in reported
    assert read_registry_version() in reported


def test_a_type_spelt_in_another_case_keeps_its_series() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_typed_group(source, "generator", "solar")

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "generator", "solar", "p_max_pu")
    assert normalise_held_value(held) == tuple(_SERIES_BY_ATTRIBUTE["p_max_pu"])


def test_a_column_the_framework_does_not_declare_is_carried() -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", future_input=[0.4, 0.5, 0.6])

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "Generator", "solar", "future_input")
    assert normalise_held_value(held) == (0.4, 0.5, 0.6)


def test_an_extra_ports_solved_flow_is_left_out() -> None:
    # Arrange
    source = _build_three_hourly()
    source.add("Bus", "zone_2")
    add: Any = source.add
    add("Link", "electrolyser", bus0="zone_1", bus1="zone_2", p2=[0.1, 0.2, 0.3])
    # The check below passes as well when no column was written, so the setup is checked.
    assert "electrolyser" in source.links_t["p2"].columns

    # Act
    imported = _import(source)

    # Assert
    assert _list_series_attributes(imported, "Link", "electrolyser") == []


@pytest.mark.parametrize(
    ("column", "values"),
    [("status_text", ["on", "off", "on"]), ("available", [True, False, True])],
    ids=["text", "boolean"],
)
def test_a_column_that_is_not_numbers_is_refused_and_reported(
    caplog: pytest.LogCaptureFixture, column: str, values: list[Any]
) -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "solar", **{column: values})

    # Act
    imported = _import(source)

    # Assert
    assert _list_series_attributes(imported, "Generator", "solar") == []
    assert any(repr(column) in message for message in _list_messages(caplog))


def test_one_components_unusable_column_costs_only_that_component(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    source = _build_three_hourly()
    _add_generator(source, "good")
    _add_generator(source, "bad")
    # Through `add`, pypsa drops a column whose type differs from the frame's first one,
    # so the frame is built here, one column per component.
    frame = pd.DataFrame(index=source.snapshots)
    frame["good"] = [0.1, 0.2, 0.3]
    frame["bad"] = ["on", "off", "on"]
    generators_t: Any = source.generators_t
    generators_t["future_input"] = frame

    # Act
    imported = _import(source)

    # Assert
    held = _find_series(imported, "Generator", "good", "future_input")
    assert normalise_held_value(held) == (0.1, 0.2, 0.3)
    assert _list_series_attributes(imported, "Generator", "bad") == []
    messages = _list_messages(caplog)
    assert any("bad" in message for message in messages)
    assert not any("'good'" in message for message in messages)
