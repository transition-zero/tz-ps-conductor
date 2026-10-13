from __future__ import annotations

import math
import warnings
from collections.abc import Iterator

import pytest
import tz_ps_pypsa
from tz_ps_models import AttributeFailure, ComponentModel, ValueShapeError

from tz_ps_composer import (
    ComponentAddition,
    ComponentChange,
    ComponentEdit,
    ComponentEditRefusedError,
    ComponentHasReferrersError,
    ComponentRemoval,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    Network,
    edit_components,
)
from tz_ps_composer.component_edits import get_component

_NOT_A_NUMBER = "a boolean is not a number"


def _network() -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.set_timesteps(["t0", "t1"])
    network.add_component("Bus", "b")
    network.add_component("Generator", "gas", bus="b", p_nom=50.0)
    return network


def _list_failures(refusal: pytest.ExceptionInfo[ComponentEditRefusedError]) -> list[str]:
    return [f"{failure.attribute} - {failure.message}" for failure in _get_failures(refusal)]


def _list_refused_attributes(refusal: pytest.ExceptionInfo[ComponentEditRefusedError]) -> list[str]:
    return [failure.attribute for failure in _get_failures(refusal)]


def _get_failures(
    refusal: pytest.ExceptionInfo[ComponentEditRefusedError],
) -> tuple[AttributeFailure, ...]:
    cause = refusal.value.cause
    assert isinstance(cause, InvalidComponentAttributesError | ValueShapeError)
    return cause.failures


def _get_generator(network: Network, name: str) -> ComponentModel:
    return _get_component(network, "Generator", name)


def _get_component(network: Network, component_type: str, name: str) -> ComponentModel:
    component = network.find_component(component_type, name)
    assert component is not None
    return component


def test_an_edit_reads_the_network_the_edit_before_it_left() -> None:
    network = _network()

    edit_components(
        network,
        [
            ComponentAddition("Bus", "c"),
            ComponentChange("Bus", "c", set={"v_nom": 220.0}),
        ],
    )

    assert _get_component(network, "Bus", "c").model_dump()["v_nom"] == 220.0


def test_a_refused_edit_leaves_the_network_as_it_was() -> None:
    network = _network()

    with pytest.raises(ComponentEditRefusedError):
        edit_components(
            network,
            [
                ComponentChange("Generator", "gas", set={"p_nom": 70.0}),
                ComponentAddition("Generator", "wind", {"bus": "b", "p_nom": "lots"}),
            ],
        )

    assert _get_generator(network, "gas").model_dump()["p_nom"] == 50.0


def test_a_refused_call_keeps_every_handle_valid() -> None:
    network = _network()
    handle = network.get_component_handle("Generator", "gas")

    with pytest.raises(ComponentEditRefusedError):
        edit_components(
            network,
            [
                ComponentChange("Generator", "gas", set={"p_nom": 70.0}),
                ComponentAddition("Generator", "gas"),
            ],
        )

    assert handle.find_value("p_nom") == 50.0


def test_a_handle_on_a_component_no_edit_names_survives_a_call_that_applies() -> None:
    network = _network()
    handle = network.get_component_handle("Bus", "b")

    edit_components(network, [ComponentAddition("Bus", "c")])

    handle.set(v_nom=110.0)
    assert _get_component(network, "Bus", "b").model_dump()["v_nom"] == 110.0


def test_a_refusal_holds_the_index_of_the_refused_edit() -> None:
    edits: list[ComponentEdit] = [
        ComponentAddition("Bus", "c"),
        ComponentAddition("Bus", "b"),
        ComponentAddition("Bus", "d"),
    ]

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), edits)

    assert refusal.value.index == 1
    assert isinstance(refusal.value.cause, DuplicateComponentError)


def test_the_first_refused_edit_comes_before_an_error_in_reading_a_later_one() -> None:
    def iterate_edits() -> Iterator[ComponentEdit]:
        yield ComponentAddition("Bus", "b")
        raise RuntimeError("the next edit cannot be read")

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), iterate_edits())

    assert refusal.value.index == 0


def test_a_removal_is_checked_against_the_end_state() -> None:
    network = _network()

    edit_components(
        network,
        [ComponentRemoval("Bus", "b"), ComponentRemoval("Generator", "gas")],
    )

    assert network.components == ()


def test_a_required_referrer_that_the_edits_leave_refuses_the_removal() -> None:
    edits: list[ComponentEdit] = [ComponentAddition("Bus", "c"), ComponentRemoval("Bus", "b")]

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), edits)

    assert refusal.value.index == 1
    assert isinstance(refusal.value.cause, ComponentHasReferrersError)


def test_edits_that_undo_each_other_change_nothing() -> None:
    outcome = edit_components(
        _network(),
        [
            ComponentChange("Generator", "gas", set={"p_nom": 70.0}),
            ComponentChange("Generator", "gas", set={"p_nom": 50.0}),
        ],
    )

    assert outcome.has_changed is False


def test_a_change_to_the_held_values_changes_nothing() -> None:
    outcome = edit_components(
        _network(), [ComponentChange("Generator", "gas", set={"p_nom": 50.0})]
    )

    assert outcome.has_changed is False


def test_a_change_to_a_value_changes_the_network() -> None:
    outcome = edit_components(
        _network(), [ComponentChange("Generator", "gas", set={"p_nom": 70.0})]
    )

    assert outcome.has_changed is True


def test_written_by_names_the_last_edit_that_wrote_a_component() -> None:
    outcome = edit_components(
        _network(),
        [
            ComponentChange("Generator", "gas", set={"p_nom": 60.0}),
            ComponentAddition("Bus", "c"),
            ComponentChange("Generator", "gas", set={"p_nom": 70.0}),
        ],
    )

    assert outcome.written_by == {("Generator", "gas"): 2, ("Bus", "c"): 1}


def test_a_removal_takes_its_component_out_of_written_by() -> None:
    outcome = edit_components(
        _network(),
        [
            ComponentChange("Generator", "gas", set={"p_nom": 60.0}),
            ComponentRemoval("Bus", "b", cascade=True),
        ],
    )

    assert outcome.written_by == {}


def test_removed_lists_each_cascade_after_the_component_its_removal_named() -> None:
    outcome = edit_components(_network(), [ComponentRemoval("Bus", "b", cascade=True)])

    assert [(c.component_type, c.name) for c in outcome.removed] == [
        ("Bus", "b"),
        ("Generator", "gas"),
    ]


def test_each_component_is_reported_as_its_edit_left_it() -> None:
    outcome = edit_components(
        _network(),
        [
            ComponentAddition("Generator", "wind", {"bus": "b"}),
            ComponentChange("Bus", "b", set={"name": "c"}),
        ],
    )

    wind = outcome.components[0]
    assert wind is not None
    assert wind.model_dump()["bus"] == "b"
    assert outcome.components[1] is not None


def test_an_addition_writes_a_curve_in_its_attributes() -> None:
    network = _network()

    edit_components(
        network,
        [
            ComponentAddition(
                "Generator", "wind", {"bus": "b", "capital_cost": {0.0: 0.0, 1.0: 2.0}}
            )
        ],
    )

    handle = network.get_component_handle("Generator", "wind")
    assert handle.find_curve("capital_cost") == {0.0: 0.0, 1.0: 2.0}


def test_an_addition_reports_refused_values_and_refused_curves_together() -> None:
    addition = ComponentAddition(
        "Generator", "wind", {"bus": "b", "p_nom": "lots", "capital_cost": {"zero": 0.0}}
    )

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [addition])

    assert _list_refused_attributes(refusal) == [
        "p_nom",
        "capital_cost",
    ]


def test_a_series_in_an_addition_is_refused() -> None:
    addition = ComponentAddition("Generator", "wind", {"bus": "b", "p_max_pu": [0.1, 0.2]})

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [addition])

    assert _list_failures(refusal) == [
        "p_max_pu - a series is not sent in a component body; PATCH the network's series"
    ]


def test_a_change_that_sets_a_held_series_is_refused() -> None:
    network = _network()
    network.get_component_handle("Generator", "gas").set(p_max_pu=[0.1, 0.2])

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(network, [ComponentChange("Generator", "gas", set={"p_max_pu": 0.5})])

    assert _list_refused_attributes(refusal) == ["p_max_pu"]


def test_a_change_that_clears_a_held_series_is_refused() -> None:
    network = _network()
    network.get_component_handle("Generator", "gas").set(p_max_pu=[0.1, 0.2])

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(network, [ComponentChange("Generator", "gas", clear=["p_max_pu"])])

    assert _list_refused_attributes(refusal) == ["p_max_pu"]


def test_a_boolean_is_reported_after_the_model_refusals() -> None:
    addition = ComponentAddition("Generator", "wind", {"foo": 1, "capital_cost": True})

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [addition])

    assert _list_failures(refusal) == [
        "bus - Field required",
        "foo - Extra inputs are not permitted",
        f"capital_cost - {_NOT_A_NUMBER}",
    ]


def test_a_failure_the_caller_found_keeps_its_place_among_the_booleans() -> None:
    change = ComponentChange(
        "Generator",
        "gas",
        set={"p_nom": math.nan, "marginal_cost": True},
        refused=(AttributeFailure("p_nom", "a raw NaN"),),
    )

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [change])

    assert _list_failures(refusal) == ["p_nom - a raw NaN", f"marginal_cost - {_NOT_A_NUMBER}"]


def test_a_failure_the_caller_found_is_raised_when_the_model_accepts() -> None:
    change = ComponentChange(
        "Generator",
        "gas",
        set={"p_nom": math.nan},
        refused=(AttributeFailure("p_nom", "a raw NaN"),),
    )

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [change])

    assert _list_failures(refusal) == ["p_nom - a raw NaN"]


def test_an_attribute_the_model_refuses_keeps_the_model_entry_alone() -> None:
    change = ComponentChange(
        "Generator", "gas", set={"p_nom": "lots"}, refused=(AttributeFailure("p_nom", "a raw NaN"),)
    )

    with pytest.raises(ComponentEditRefusedError) as refusal:
        edit_components(_network(), [change])

    assert _list_refused_attributes(refusal) == ["p_nom"]
    assert "a raw NaN" not in str(refusal.value.cause)


def test_get_component_finds_a_component_stored_under_another_casing_of_its_type() -> None:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        network = Network.parse_model(
            {
                "name": "n",
                "framework_name": tz_ps_pypsa.FRAMEWORK_NAME,
                "components": [{"component_type": "generator", "name": "g"}],
            }
        )

    assert get_component(network, "Generator", "g").component_type == "generator"
