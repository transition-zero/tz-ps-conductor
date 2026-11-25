"""What the Calliope translate step raises for content it cannot model.

It carries no located problem yet, only its own text: the locations are sub-issue #2536.
"""

from __future__ import annotations

import pandas as pd
import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models import InvalidNetworkFileError

_TIMESTEPS = pd.date_range("2005-01-01", periods=2, freq="h")
_ACTIVE = (("region1", "ccgt"), ("region2", "ccgt"))


def _build_read_model_whose_tech_level_value_differs_by_node() -> ReadModel:
    # `base_tech` is a tech-level input, so one value for each node has nowhere to go.
    index = pd.MultiIndex.from_tuples(
        [("region1", "ccgt"), ("region2", "ccgt")], names=["nodes", "techs"]
    )
    return ReadModel(
        name="model",
        timesteps=_TIMESTEPS,
        inputs={"base_tech": pd.Series(["supply", "demand"], index=index)},
        active_pairs=_ACTIVE,
        settings={"mode": "base"},
        math={},
        custom_parameters=frozenset(),
    )


def test_a_network_that_is_no_read_model_raises_the_typed_error() -> None:
    with pytest.raises(InvalidNetworkFileError) as refused:
        CalliopeFramework().import_network("not a ReadModel")

    assert refused.value.problems == ()
    assert "ReadModel" in str(refused.value)


def test_a_component_type_that_is_no_name_raises_the_typed_error() -> None:
    with pytest.raises(InvalidNetworkFileError) as refused:
        CalliopeFramework().build_component({"component_type": 5, "name": "ccgt"})

    assert refused.value.problems == ()
    assert "component_type" in str(refused.value)


def test_a_tech_level_value_that_differs_by_node_raises_the_typed_error() -> None:
    read = _build_read_model_whose_tech_level_value_differs_by_node()

    with pytest.raises(InvalidNetworkFileError) as refused:
        CalliopeFramework().import_network(read)

    assert refused.value.problems == ()
    assert "base_tech" in str(refused.value)


def _build_read_model_whose_attribute_name_is_refused() -> ReadModel:
    # A bracketed name of no declared family, which the component class refuses as a
    # synthesised pydantic error.
    return ReadModel(
        name="model",
        timesteps=_TIMESTEPS,
        inputs={
            "base_tech": pd.Series(["supply"], index=pd.Index(["ccgt"], name="techs")),
            "flow_cap_max[nope]": pd.Series([1.0], index=pd.Index(["ccgt"], name="techs")),
        },
        active_pairs=(("region1", "ccgt"),),
        settings={"mode": "base"},
        math={},
        custom_parameters=frozenset(),
    )


def test_a_refused_attribute_name_raises_the_typed_error() -> None:
    read = _build_read_model_whose_attribute_name_is_refused()

    with pytest.raises(InvalidNetworkFileError) as refused:
        CalliopeFramework().import_network(read)

    assert refused.value.problems == ()
    assert "flow_cap_max[nope]" in str(refused.value)


def test_a_refused_attribute_name_keeps_no_pydantic_url_or_input() -> None:
    read = _build_read_model_whose_attribute_name_is_refused()

    with pytest.raises(InvalidNetworkFileError) as refused:
        CalliopeFramework().import_network(read)

    assert "errors.pydantic.dev" not in str(refused.value)
    assert "input_value" not in str(refused.value)
