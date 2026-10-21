from __future__ import annotations

from collections.abc import Callable

import numpy as np
import pandas as pd
import pytest
import tz_ps_pypsa
from tz_ps_models import ComponentModel, NetworkModel, NetworkStatus, ValueShapeError

from tz_ps_composer import ComponentHandle
from tz_ps_composer.network import Network


def test_a_handle_offers_component_operations_only() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Generator", "wind", bus="a")

    handle = network.get_component_handle("Generator", "wind")

    offered = sorted(name for name in dir(handle) if not name.startswith("_"))
    assert offered == ["clear", "component", "find_curve", "find_value", "set", "set_curve"]


def test_clear_empties_a_constant_expanded_port() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Link", "l3", bus0="a", bus1="b", bus2="c", efficiency2=0.9)
    handle = network.get_component_handle("Link", "l3")

    handle.clear("efficiency2")

    assert handle.find_value("efficiency2") is None
    assert handle.component.model_dump()["bus2"] == "c"


def test_set_writes_an_expanded_port() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Link", "l3", bus0="a", bus1="b", bus2="c")
    handle = network.get_component_handle("Link", "l3")

    handle.set(efficiency2=0.8)

    assert handle.find_value("efficiency2") == 0.8


def _generator_network() -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(["t0", "t1"])
    network.add_component("Generator", "wind", bus="a", p_max_pu=[0.1, 0.2])
    return network


def test_set_names_the_component_type_that_lacks_the_attribute() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError, match="p_nomm - is not an attribute of Generator"):
        handle.set(p_nomm=1.0)


def test_set_curve_names_the_component_type_that_lacks_the_attribute() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError, match="p_nomm - is not an attribute of Generator"):
        handle.set_curve(p_nomm={0.0: 0.0, 1.0: 1.0})


def test_set_refuses_a_series_on_an_attribute_that_takes_none() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError, match="p_nom - is not series-capable"):
        handle.set(p_nom=[1.0, 2.0])


def test_find_curve_answers_nothing_for_a_series() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    assert handle.find_curve("p_max_pu") is None


@pytest.mark.parametrize(
    "edit",
    [
        lambda handle: handle.set_curve(capital_cost={0.0: 0.0, 1.0: 1.0}),
        lambda handle: handle.clear("p_max_pu"),
    ],
    ids=["set_curve", "clear"],
)
def test_an_edit_through_a_handle_drops_the_results_the_network_held(
    edit: Callable[[ComponentHandle[ComponentModel]], object],
) -> None:
    network = _generator_network()
    network.model.status = NetworkStatus.SUCCEEDED
    handle = network.get_component_handle("Generator", "wind")

    edit(handle)

    assert network.model.status is NetworkStatus.NOT_RUN


@pytest.mark.parametrize(
    "edit",
    [
        lambda handle: handle.set(p_nom=120.0),
        lambda handle: handle.set_curve(capital_cost={0.0: 0.0, 1.0: 1.0}),
        lambda handle: handle.clear("p_max_pu"),
    ],
    ids=["set", "set_curve", "clear"],
)
def test_an_edit_returns_the_handle_it_was_called_on(
    edit: Callable[[ComponentHandle[ComponentModel]], object],
) -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    assert edit(handle) is handle


def test_a_refused_series_names_the_item_that_failed() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError) as refused:
        handle.set(p_max_pu=[0.1, "abc"])

    (failure,) = refused.value.failures
    assert failure.attribute == "p_max_pu"
    assert (
        failure.message
        == "item 1: Input should be a valid number, unable to parse string as a number"
    )


@pytest.mark.parametrize(
    "write",
    [
        lambda network, value: network.add_component("Generator", "solar", bus="a", p_nom=value),
        lambda network, value: network.get_component_handle("Generator", "wind").set(p_nom=value),
    ],
    ids=["add", "set"],
)
def test_a_data_frame_is_refused_alike_by_add_and_set(
    write: Callable[[Network, object], object],
) -> None:
    network = _generator_network()
    frame = pd.DataFrame({"x": [1.0, 2.0]}, index=["t0", "t1"])

    with pytest.raises(ValueShapeError) as refused:
        write(network, frame)

    assert refused.value.failures == (("p_nom", "is not a one-dimensional series"),)


def test_a_series_is_accepted_on_numeric_timesteps() -> None:
    # Numeric labels are canonicalised to strings, so the Series' own integer index has
    # to be canonicalised the same way to match them.
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).set_timesteps([0, 1, 2])

    network.add_component("Generator", "solar", bus="a", p_max_pu=pd.Series([0.1, 0.4, 0.2]))

    handle = network.get_component_handle("Generator", "solar")
    held = handle.find_value("p_max_pu")
    assert isinstance(held, np.ndarray)
    assert held.tolist() == [0.1, 0.4, 0.2]


def test_a_refused_curve_names_the_breakpoint_that_failed_by_its_x_value() -> None:
    # Written out of order: the curve is sorted before it is checked, so a position would
    # name the sorted curve rather than anything the caller wrote.
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError) as refused:
        handle.set_curve(capital_cost={500.0: "abc", 0.0: 0.0, 1000.0: 4.0})  # type: ignore[arg-type]

    (failure,) = refused.value.failures
    assert failure.attribute == "capital_cost"
    assert (
        failure.message
        == "x 500.0: Input should be a valid number, unable to parse string as a number"
    )


def test_set_reports_a_case_only_clash_beside_the_other_refusals() -> None:
    network = Network.parse_model(NetworkModel(name="n", framework_name="unregistered-framework"))
    network.add_component("Thing", "t", foo=1.0)
    handle = network.get_component_handle("Thing", "t")

    with pytest.raises(ValueShapeError) as refused:
        handle.set(Foo=2.0, bar=object())

    assert {failure.attribute for failure in refused.value.failures} == {"Foo", "bar"}
    assert handle.find_value("foo") == 1.0


def test_set_refuses_a_private_name_on_a_generic_component_and_writes_nothing() -> None:
    network = Network.parse_model(NetworkModel(name="n", framework_name="unregistered-framework"))
    network.add_component(ComponentModel(component_type="Bus", name="b"))
    handle = network.get_component_handle("Bus", "b")

    with pytest.raises(ValueShapeError, match="_explicit_parameters - is not an attribute of Bus"):
        handle.set(_explicit_parameters=1.0)

    assert handle.component.model_dump() == {"name": "b", "component_type": "Bus", "unmapped": {}}


def test_set_refuses_a_boolean_in_a_numeric_attribute_and_writes_nothing() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(ValueShapeError, match="p_nom - a boolean is not a number"):
        handle.set(p_nom=True, marginal_cost=3.0)

    assert handle.find_value("marginal_cost") is None


def test_set_curve_refuses_a_boolean_level_in_a_numeric_attribute() -> None:
    handle = _generator_network().get_component_handle("Generator", "wind")

    with pytest.raises(
        ValueShapeError, match="capital_cost - breakpoint 0: a boolean is not a number"
    ):
        handle.set_curve(capital_cost={0: True, 1: 2.0})

    assert handle.find_curve("capital_cost") is None
