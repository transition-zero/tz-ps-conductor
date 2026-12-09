"""A version stored before every write spelled a non-finite number as a string still loads.

Such a document can hold a non-finite number of an inline series in three spellings: the
string, the bare token that ``json.dumps`` writes, and ``null``.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
)

KEY = NetworkKey(project="acme", name="baseline")

_OLDER_SPELLINGS = '["NaN", NaN, null, "Infinity", Infinity, "-Infinity", -Infinity, 1.5]'

_PLACEHOLDER = "older spellings"

_READ_BACK = ["nan", "nan", "nan", "inf", "inf", "-inf", "-inf", "1.5"]

_WRITTEN_AGAIN = ["NaN", "NaN", "NaN", "Infinity", "Infinity", "-Infinity", "-Infinity", 1.5]

_TIMESTEP_COUNT = 513
"""More values than a test can read at a glance."""

_KEEPS_A_SHORT_SERIES = 512
"""The inline limit these warehouses take. A version stored before the strings kept a short
series in its document, and the default keeps none, so the layout under test needs it."""

_LONG_VALUES = (math.nan, math.inf, *(float(index) for index in range(_TIMESTEP_COUNT - 2)))


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _build_network() -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(_TIMESTEP_COUNT))
    short = ComponentModel(name="short", component_type="Generator")
    long = ComponentModel(name="long", component_type="Generator")
    network.set_components([short, long])
    short.set_parameter(Parameter(attribute="p", values=[0.0] * 8), check_capability=False)
    long.set_parameter(Parameter(attribute="p", values=_LONG_VALUES), check_capability=False)
    return network


def _store_with_older_spellings(root: Path) -> None:
    networks = JsonNetworkWarehouse(root, _KEEPS_A_SHORT_SERIES)
    JsonProjectWarehouse(root, networks).create(ProjectModel(name=KEY.project))
    networks.add(_build_network(), "create network")
    path = build_network_record_path(root, KEY.project, KEY.name)
    record = json.loads(path.read_text(encoding="utf-8"))
    (short,) = (
        parameter
        for parameter in record["network"]["parameters"]
        if parameter["component_name"] == "short"
    )
    short["values"] = _PLACEHOLDER
    text = json.dumps(record, indent=2).replace(json.dumps(_PLACEHOLDER), _OLDER_SPELLINGS)
    path.write_text(text, encoding="utf-8")


def _spell_values(networks: NetworkWarehouse, name: str) -> list[str]:
    network = networks.get_version(KEY).network
    held = network.find_component(ComponentKey(name=name, component_type="Generator"))
    assert held is not None
    (series,) = held.parameters
    return [repr(value) for value in series.values.tolist()]


def _find_stored_values(networks: NetworkWarehouse, name: str) -> list[object]:
    (short,) = (
        parameter
        for parameter in networks.get_document(KEY).document["parameters"]
        if parameter["component_name"] == name
    )
    values: list[object] = short["values"]
    return values


def _build_git_networks(root: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(root, _KEEPS_A_SHORT_SERIES)
    GitJsonProjectWarehouse(root, networks)
    return networks


class TestAVersionStoredBeforeTheStrings:
    def test_the_json_warehouse_reads_each_spelling(self, tmp_path: Path) -> None:
        _store_with_older_spellings(tmp_path)

        assert (
            _spell_values(JsonNetworkWarehouse(tmp_path, _KEEPS_A_SHORT_SERIES), "short")
            == _READ_BACK
        )

    def test_the_git_warehouse_imports_each_spelling(self, tmp_path: Path) -> None:
        _store_with_older_spellings(tmp_path)

        assert _spell_values(_build_git_networks(tmp_path), "short") == _READ_BACK

    def test_its_long_series_still_reads_back(self, tmp_path: Path) -> None:
        _store_with_older_spellings(tmp_path)

        held = _spell_values(JsonNetworkWarehouse(tmp_path, _KEEPS_A_SHORT_SERIES), "long")

        assert held == [repr(value) for value in _LONG_VALUES]

    def test_a_version_the_json_warehouse_authors_from_it_writes_the_strings(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        _store_with_older_spellings(tmp_path)
        networks = JsonNetworkWarehouse(tmp_path, _KEEPS_A_SHORT_SERIES)

        # Act
        networks.update(KEY, None, "mark failed", status=NetworkStatus.FAILED)

        # Assert
        assert _find_stored_values(networks, "short") == _WRITTEN_AGAIN

    def test_the_version_the_git_warehouse_imports_holds_the_numbers(self, tmp_path: Path) -> None:
        """The import splits a series by the default limit rather than by this warehouse's
        own, so it sends even a short series to parquet, where no spelling applies. The
        numbers themselves must still survive the import."""
        # Arrange
        _store_with_older_spellings(tmp_path)

        # Act
        networks = _build_git_networks(tmp_path)

        # Assert
        (short,) = (
            parameter
            for parameter in networks.get_document(KEY).document["parameters"]
            if parameter["component_name"] == "short"
        )
        assert short["form"] == "parquet"
        assert _spell_values(networks, "short") == _READ_BACK
