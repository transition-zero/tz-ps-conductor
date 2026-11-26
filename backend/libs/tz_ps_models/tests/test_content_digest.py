from __future__ import annotations

import math
from collections.abc import Callable
from typing import ClassVar, Literal

import numpy as np
import pytest
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    FloatArray,
    NetworkModel,
    Parameter,
    ValueKind,
)


class _Generator(ComponentModel):
    component_type: Literal["Generator"] = "Generator"
    series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})
    p_max_pu: float | FloatArray | None = None
    p_nom: float | None = None


def _build_network() -> NetworkModel:
    network = NetworkModel(name="grid", framework_name="unregistered", timesteps=("a", "b", "c"))
    generator = _Generator(name="gas", p_max_pu=np.array([0.5, math.nan, 1.0]), p_nom=100.0)
    generator.set_parameter(
        Parameter(attribute="efficiency", value_kind=ValueKind.CONSTANT, values=[0.4]),
        check_capability=False,
    )
    network.set_components([generator])
    return network


def _find_generator(network: NetworkModel) -> ComponentModel:
    found = network.find_component(ComponentKey(name="gas", component_type="Generator"))
    assert found is not None
    return found


def _change_one_series_value(network: NetworkModel) -> None:
    _find_generator(network).p_max_pu = [0.5, math.nan, 0.9]


def _change_the_constant(network: NetworkModel) -> None:
    _find_generator(network).set_parameter(
        Parameter(attribute="efficiency", value_kind=ValueKind.CONSTANT, values=[0.5]),
        check_capability=False,
    )


def _change_a_scalar(network: NetworkModel) -> None:
    _find_generator(network).p_nom = 101.0


def _change_the_metadata(network: NetworkModel) -> None:
    network.metadata = {"objective": 1.0}


def _replace_the_nan_with_a_number(network: NetworkModel) -> None:
    _find_generator(network).p_max_pu = [0.5, 0.5, 1.0]


def _add_an_attachment(network: NetworkModel) -> None:
    network.attachments = {"notes.txt": b"one"}


_EDITS: dict[str, Callable[[NetworkModel], None]] = {
    "one series value": _change_one_series_value,
    "a constant": _change_the_constant,
    "a scalar": _change_a_scalar,
    "the metadata": _change_the_metadata,
    "nan to a number": _replace_the_nan_with_a_number,
    "an attachment": _add_an_attachment,
}


class TestTheContentDigest:
    def test_equal_networks_have_one_digest(self) -> None:
        assert _build_network().hash_content() == _build_network().hash_content()

    def test_a_loaded_copy_has_the_digest_of_the_network_it_was_saved_from(self) -> None:
        network = _build_network()

        loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

        assert loaded.hash_content() == network.hash_content()

    def test_a_change_to_an_attachments_bytes_changes_the_digest(self) -> None:
        network = _build_network()
        network.attachments = {"notes.txt": b"one"}
        before = network.hash_content()

        network.attachments = {"notes.txt": b"two"}

        assert network.hash_content() != before

    @pytest.mark.parametrize("edit", _EDITS.values(), ids=_EDITS.keys())
    def test_an_edit_changes_the_digest(self, edit: Callable[[NetworkModel], None]) -> None:
        network = _build_network()
        before = network.hash_content()

        edit(network)

        assert network.hash_content() != before
