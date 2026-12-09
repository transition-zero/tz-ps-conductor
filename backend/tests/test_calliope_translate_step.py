"""The Calliope translate step against the contract every framework's keeps.

The file's path names Calliope, so `conftest.py` marks it for the one shard that
installs Calliope.
"""

from __future__ import annotations

from typing import Any

import pandas as pd
import pytest
from tz_ps_calliope import FRAMEWORK_NAME
from tz_ps_calliope.read_model import ReadModel
from tz_ps_models.framework import Framework
from tz_ps_testing.translate_step_contract import TranslateStepContract

_TIMESTEPS = pd.date_range("2005-01-01", periods=2, freq="h")
_ACTIVE = (("region1", "ccgt"), ("region2", "ccgt"))


def _build_a_tech_level_value_that_differs_by_node() -> ReadModel:
    # `base_tech` is a tech-level input, so one value for each node has nowhere to go.
    index = pd.MultiIndex.from_tuples(list(_ACTIVE), names=["nodes", "techs"])
    return ReadModel(
        name="model",
        timesteps=_TIMESTEPS,
        inputs={"base_tech": pd.Series(["supply", "demand"], index=index)},
        active_pairs=_ACTIVE,
        settings={"mode": "base"},
        math={},
        custom_parameters=frozenset(),
    )


def _build_an_attribute_name_of_no_family() -> ReadModel:
    # A bracketed name the component class refuses, which reaches the translate step
    # whether or not the file reader read it.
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


class TestTheCalliopeTranslateStep(TranslateStepContract):
    @pytest.fixture()
    def framework(self) -> Framework:
        return Framework.get(FRAMEWORK_NAME)

    @pytest.fixture()
    def refused_networks(self) -> dict[str, Any]:
        return {
            "a tech-level value that differs by node": (
                _build_a_tech_level_value_that_differs_by_node()
            ),
            "an attribute name of no declared family": _build_an_attribute_name_of_no_family(),
        }
