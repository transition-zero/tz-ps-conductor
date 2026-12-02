"""The PyPSA translate step against the contract every framework's keeps."""

from __future__ import annotations

from typing import Any

import pandas as pd
import pypsa
import pytest
from tz_ps_models.framework import Framework
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_testing.translate_step_contract import TranslateStepContract

_SNAPSHOTS = pd.date_range("2030-01-01", periods=3, freq="h")


def _build_two_buses_and_a_link() -> pypsa.Network:
    network = pypsa.Network(name="refused")
    network.set_snapshots(_SNAPSHOTS)  # type: ignore[arg-type]
    network.add("Bus", ["b0", "b1"])
    network.add("Link", "l0", bus0="b0", bus1="b1", p_nom=10.0)
    return network


def _build_a_number_for_a_bus() -> pypsa.Network:
    network = _build_two_buses_and_a_link()
    links = network.components["links"].static
    links["bus0"] = [5]
    return network


def _build_a_generator() -> pypsa.Network:
    network = pypsa.Network(name="refused")
    network.set_snapshots(_SNAPSHOTS)  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add("Generator", "g0", bus="b0", p_nom=1.0)
    return network


def _build_a_misaligned_series() -> pypsa.Network:
    network = _build_a_generator()
    generators: Any = network.generators_t
    generators["p_max_pu"] = pd.DataFrame(
        {"g0": [0.1, 0.2, 0.3]}, index=pd.Index(["other", "rows", "again"])
    )
    return network


def _build_a_nul_character_in_a_name() -> pypsa.Network:
    network = _build_a_generator()
    static = network.components["generators"].static
    static.index = pd.Index(["g\x000"], name="Generator")
    return network


def _build_a_structured_time_axis() -> pypsa.Network:
    network = pypsa.Network(name="refused")
    network.add("Bus", "b0")
    # pypsa types `snapshots` as a plain Sequence; a MultiIndex is what a multi-period
    # model carries.
    network.snapshots = pd.MultiIndex.from_product(  # type: ignore[assignment]
        [[2030, 2040], _SNAPSHOTS[:2]], names=["period", "timestep"]
    )
    return network


class TestThePypsaTranslateStep(TranslateStepContract):
    @pytest.fixture()
    def framework(self) -> Framework:
        return Framework.get(FRAMEWORK_NAME)

    @pytest.fixture()
    def refused_networks(self) -> dict[str, Any]:
        return {
            "a number for a bus a link needs": _build_a_number_for_a_bus(),
            "a series over rows that are not the timesteps": _build_a_misaligned_series(),
            "a NUL character in a component name": _build_a_nul_character_in_a_name(),
            "a time axis of pairs": _build_a_structured_time_axis(),
        }
