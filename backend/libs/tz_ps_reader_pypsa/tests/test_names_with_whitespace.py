from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from typing import Any

import pytest
from tz_ps_models import ComponentKey, NetworkFileWarning, NetworkModel
from tz_ps_models.parameter import ValueKind

pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

NBSP = "\xa0"


def _import(network: Any, tmp_path: Path) -> NetworkModel:
    from tz_ps_pypsa.statics import import_pypsa_network
    from tz_ps_reader_pypsa.loader import load_pypsa_network

    path = tmp_path / "network.nc"
    network.export_to_netcdf(path)
    return import_pypsa_network(load_pypsa_network(path))


def _list_located_warnings(caplog: pytest.LogCaptureFixture) -> list[tuple[str, str]]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return sorted((warning.location, warning.message) for warning in found if warning is not None)


def _read_value(model: NetworkModel, component_type: str, name: str, attribute: str) -> Any:
    return getattr(_get_component(model, component_type, name), attribute)


def _find_parameter(model: NetworkModel, component_type: str, name: str, attribute: str) -> Any:
    component = _get_component(model, component_type, name)
    return next(held for held in component.parameters if held.attribute == attribute)


def _get_component(model: NetworkModel, component_type: str, name: str) -> Any:
    component = model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None, [held.name for held in model.components]
    return component


@pytest.fixture()
def model(tmp_path: Path) -> NetworkModel:
    import pypsa

    network = pypsa.Network(name="whitespace")
    network.set_snapshots(range(3))
    network.add("Bus", ["b0", f"b1{NBSP}"])
    network.add("Carrier", f"wind{NBSP}")
    network.add(
        "Generator",
        f"g{NBSP}",
        bus=f"b1{NBSP}",
        carrier=f"wind{NBSP}",
        p_nom=100.0,
        marginal_cost={0.0: 0.0, 1.0: 30.0},
    )
    network.generators_t.p_max_pu[f"g{NBSP}"] = [0.1, 0.2, 0.3]
    network.add("Line", "l0", bus0="b0", bus1=f"b1{NBSP}", x=0.1, s_nom=10.0)
    return _import(network, tmp_path)


class TestANameWithWhitespaceAtItsEnd:
    def test_the_component_imports_under_the_stripped_name(self, model: NetworkModel) -> None:
        names = {(held.component_type, held.name) for held in model.components}

        assert {("Generator", "g"), ("Bus", "b1"), ("Carrier", "wind")} <= names
        assert not any(name != name.strip() for _, name in names), names

    def test_the_component_keeps_its_static_values(self, model: NetworkModel) -> None:
        assert _read_value(model, "Generator", "g", "p_nom") == 100.0

    def test_a_reference_to_it_names_the_stripped_name(self, model: NetworkModel) -> None:
        assert _read_value(model, "Generator", "g", "bus") == "b1"
        assert _read_value(model, "Generator", "g", "carrier") == "wind"
        assert _read_value(model, "Line", "l0", "bus1") == "b1"

    def test_its_series_follows_it(self, model: NetworkModel) -> None:
        series = _find_parameter(model, "Generator", "g", "p_max_pu")

        assert series.values.tolist() == [0.1, 0.2, 0.3]

    def test_its_curve_follows_it(self, model: NetworkModel) -> None:
        curve = _find_parameter(model, "Generator", "g", "marginal_cost")

        assert curve.value_kind is ValueKind.CURVE
        assert curve.x_values.tolist() == [0.0, 1.0]
        assert curve.values.tolist() == [0.0, 30.0]


def test_each_changed_name_is_reported_at_its_new_name(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    import pypsa

    network = pypsa.Network(name="whitespace")
    network.add("Bus", f"b0{NBSP}")
    network.add("Generator", f" g{NBSP}", bus=f"b0{NBSP}")

    with caplog.at_level(logging.WARNING):
        _import(network, tmp_path)

    assert _list_located_warnings(caplog) == [
        ("Bus.b0", "Bus 'b0\\xa0' has whitespace at its start or end, so it was imported as 'b0'"),
        (
            "Generator.g",
            "Generator ' g\\xa0' has whitespace at its start or end, so it was imported as 'g'",
        ),
    ]


class TestTwoNamesThatAreTheSameOnceStripped:
    @pytest.fixture()
    def clashing(self) -> Any:
        import pypsa

        network = pypsa.Network(name="clash")
        network.set_snapshots(range(2))
        network.add("Bus", "b0")
        network.add("Generator", [f"g{NBSP}", "g"], bus="b0", p_nom=[10.0, 20.0])
        network.add("Generator", [f"h{NBSP}", "h "], bus="b0", p_nom=[30.0, 40.0])
        network.generators_t.p_max_pu[f"g{NBSP}"] = [0.1, 0.2]
        network.generators_t.p_max_pu["g"] = [0.3, 0.4]
        return network

    def test_the_name_already_clean_is_kept(self, clashing: Any, tmp_path: Path) -> None:
        model = _import(clashing, tmp_path)

        assert _read_value(model, "Generator", "g", "p_nom") == 20.0
        assert _find_parameter(model, "Generator", "g", "p_max_pu").values.tolist() == [0.3, 0.4]

    def test_with_no_clean_name_the_first_in_the_file_is_kept(
        self, clashing: Any, tmp_path: Path
    ) -> None:
        model = _import(clashing, tmp_path)

        generators = sorted(held.name for held in model.list_components("Generator"))
        assert generators == ["g", "h"]
        assert _read_value(model, "Generator", "h", "p_nom") == 30.0

    def test_each_component_left_out_is_reported(
        self, clashing: Any, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING):
            _import(clashing, tmp_path)

        assert _list_located_warnings(caplog) == [
            (
                "Generator.g",
                "Generator 'g\\xa0' was not imported: without the whitespace at its start or "
                "end it is 'g', the name of another Generator",
            ),
            (
                "Generator.h",
                "Generator 'h ' was not imported: without the whitespace at its start or end "
                "it is 'h', the name of another Generator",
            ),
            (
                "Generator.h",
                "Generator 'h\\xa0' has whitespace at its start or end, so it was imported as 'h'",
            ),
        ]
