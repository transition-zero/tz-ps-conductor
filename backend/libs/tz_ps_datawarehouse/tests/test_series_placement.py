"""Deciding whether a series' numbers leave the document."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from tz_ps_datawarehouse.adapters.outbound._series_codec import split_long_series
from tz_ps_datawarehouse.series_placement import HeldSeries, LengthThreshold
from tz_ps_models import Parameter


def _series(values: tuple[float, ...], attribute: str = "p") -> HeldSeries:
    return HeldSeries(
        attribute=attribute,
        component_type="Generator",
        component_name="gas",
        length=len(values),
        values=values,
    )


def _document(*parameters: dict[str, Any]) -> dict[str, Any]:
    return {"name": "baseline", "parameters": list(parameters)}


def _parameter(attribute: str, values: tuple[float, ...]) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        "component_name": "gas",
        "attribute": attribute,
        "coordinates": [],
        "values": list(values),
    }


class TestLengthThreshold:
    def test_a_series_at_the_limit_stays_in_the_document(self) -> None:
        placement = LengthThreshold(longer_than=3)

        assert placement.belongs_in_parquet(_series((1.0, 2.0, 3.0)), _document()) is False

    def test_a_series_past_the_limit_leaves(self) -> None:
        placement = LengthThreshold(longer_than=3)

        assert placement.belongs_in_parquet(_series((1.0, 2.0, 3.0, 4.0)), _document()) is True

    def test_the_limit_defaults_to_512(self) -> None:
        assert LengthThreshold().longer_than == 512


class TestInjectingOne:
    """The point of the seam: a heuristic is swapped, not edited."""

    def test_a_placement_that_takes_everything(self) -> None:
        class _Always:
            def belongs_in_parquet(self, series: HeldSeries, network: Any) -> bool:
                return True

        split = split_long_series(_document(_parameter("p", (1.0, 2.0))), _Always())

        assert split.document["parameters"][0]["form"] == "parquet"
        assert len(split.rows) == 2

    def test_a_placement_that_takes_nothing(self) -> None:
        class _Never:
            def belongs_in_parquet(self, series: HeldSeries, network: Any) -> bool:
                return False

        long_values = tuple(float(index) for index in range(10_000))
        split = split_long_series(_document(_parameter("p", long_values)), _Never())

        assert split.document["parameters"][0]["form"] == "inline"
        assert split.rows == []

    def test_it_can_decide_on_the_attribute(self) -> None:
        class _OnlyOutputs:
            def belongs_in_parquet(self, series: HeldSeries, network: Any) -> bool:
                return series.attribute == "p"

        split = split_long_series(
            _document(_parameter("p", (1.0,)), _parameter("p_max_pu", (1.0,))), _OnlyOutputs()
        )

        forms = {each["attribute"]: each["form"] for each in split.document["parameters"]}
        assert forms == {"p": "parquet", "p_max_pu": "inline"}

    def test_it_sees_the_network_the_series_is_in(self) -> None:
        """Passed as well as the series, so a heuristic can weigh one against the whole
        model — how many series it holds, how long its axis is."""
        seen: list[Any] = []

        class _Recording:
            def belongs_in_parquet(self, series: HeldSeries, network: Any) -> bool:
                seen.append(network)
                return False

        document = _document(_parameter("p", (1.0,)))
        split_long_series(document, _Recording())

        assert seen == [document]

    def test_a_constant_is_never_offered(self) -> None:
        """One number is not a series, so no placement gets a say in it."""
        offered: list[str] = []

        class _Recording:
            def belongs_in_parquet(self, series: HeldSeries, network: Any) -> bool:
                offered.append(series.attribute)
                return True

        constant = _parameter("p_nom", (100.0,))
        constant["value_kind"] = "constant"
        split_long_series(_document(constant), _Recording())

        assert offered == []


def test_the_default_placement_is_the_length_threshold() -> None:
    """Calling without one keeps every existing caller working."""
    long_values = tuple(float(index) for index in range(513))

    split = split_long_series(_document(_parameter("p", long_values)))

    assert split.document["parameters"][0]["form"] == "parquet"


class TestTheConfigReachesTheAdapter:
    """The seam is only worth having if the setting arrives at the write."""

    def test_the_config_builds_a_threshold(self) -> None:
        from tz_ps_datawarehouse import StorageConfig

        placement = StorageConfig(max_inline_series_length=4).series_placement()

        assert placement.belongs_in_parquet(_series((1.0, 2.0, 3.0, 4.0)), _document()) is False
        assert placement.belongs_in_parquet(_series((1.0,) * 5), _document()) is True

    def test_a_lowered_threshold_sends_a_short_series_to_parquet(self, tmp_path: Path) -> None:
        import tz_ps_pypsa  # noqa: F401  the components need their framework
        from tz_ps_datawarehouse import JsonNetworkWarehouse, JsonProjectWarehouse
        from tz_ps_models import ComponentKey, ComponentModel, NetworkModel, ProjectModel

        networks = JsonNetworkWarehouse(tmp_path, LengthThreshold(longer_than=2))
        projects = JsonProjectWarehouse(tmp_path, networks)
        projects.create(ProjectModel(name="acme"))
        network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
        network.timesteps = ("t1", "t2", "t3")
        generator = ComponentModel.model_validate(
            {"name": "gas", "component_type": "Generator", "bus": "zone_1"}
        )
        network.add_or_replace(generator)
        generator.set_parameter(
            Parameter(attribute="p", values=(1.0, 2.0, 3.0)), check_capability=False
        )
        projects.add_network(network, title="create network")

        assert list((tmp_path).rglob("*.parquet")), "a three-value series should have left"
        key = ComponentKey(name="gas", component_type="Generator")
        held = networks.get_version(network.network_key).network.get(key)
        assert held is not None
        assert {p.attribute: p.values for p in held.parameters}["p"] == (1.0, 2.0, 3.0)
