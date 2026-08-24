"""Where a series' numbers physically sit, and how a document says which."""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    decode_partitions,
    encode_partitions,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.series_placement import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import ComponentModel, NetworkModel, Parameter


def _parameter(attribute: str, values: tuple[float, ...], **identity: str) -> dict[str, Any]:
    return {
        "component_type": identity.get("component_type", "Generator"),
        "component_name": identity.get("component_name", "gas"),
        "attribute": attribute,
        "coordinates": [],
        "value_kind": "series",
        "values": list(values),
    }


def _network(*parameters: dict[str, Any]) -> dict[str, Any]:
    return {"name": "baseline", "timesteps": ["t1", "t2"], "parameters": list(parameters)}


def _long() -> tuple[float, ...]:
    return tuple(float(each) for each in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _short() -> tuple[float, ...]:
    return (0.1, 0.2, 0.3)


class TestSplitting:
    def test_a_short_series_keeps_its_numbers_in_the_document(self) -> None:
        split = split_long_series(_network(_parameter("p_max_pu", _short())))

        held = split.document["parameters"][0]
        assert held["values"] == [0.1, 0.2, 0.3]
        assert held["form"] == "inline"

    def test_a_long_series_leaves_its_numbers_behind(self) -> None:
        split = split_long_series(_network(_parameter("p", _long())))

        held = split.document["parameters"][0]
        assert "values" not in held
        assert held["form"] == "parquet"
        assert held["length"] == len(_long())

    def test_a_long_series_becomes_rows(self) -> None:
        split = split_long_series(_network(_parameter("p", _long())))

        assert len(split.rows) == len(_long())

    def test_a_constant_is_never_split(self) -> None:
        constant = _parameter("p_nom", (100.0,))
        constant["value_kind"] = "constant"

        split = split_long_series(_network(constant))

        assert split.document["parameters"][0]["values"] == [100.0]

    def test_the_document_it_was_given_is_not_changed(self) -> None:
        original = _network(_parameter("p", _long()))

        split_long_series(original)

        assert original["parameters"][0]["values"] == list(_long())
        assert "form" not in original["parameters"][0]


class TestRestoring:
    def test_a_long_series_comes_back(self) -> None:
        split = split_long_series(_network(_parameter("p", _long())))

        restored = restore_long_series(split.document, split.rows)

        assert restored["parameters"][0]["values"] == list(_long())

    def test_a_short_series_is_untouched(self) -> None:
        split = split_long_series(_network(_parameter("p_max_pu", _short())))

        restored = restore_long_series(split.document, split.rows)

        assert restored["parameters"][0]["values"] == [0.1, 0.2, 0.3]

    def test_a_document_with_no_form_tag_reads_as_inline(self) -> None:
        """Every series stored before the tag existed, which is why a missing one
        cannot mean anything else."""
        untagged = _network(_parameter("p_max_pu", _short()))

        restored = restore_long_series(untagged, [])

        assert restored["parameters"][0]["values"] == [0.1, 0.2, 0.3]

    def test_two_components_keep_their_own_series(self) -> None:
        first = _parameter("p", _long(), component_name="gas")
        second = _parameter("p", tuple(reversed(_long())), component_name="wind")
        split = split_long_series(_network(first, second))

        restored = restore_long_series(split.document, split.rows)

        by_name = {each["component_name"]: each["values"] for each in restored["parameters"]}
        assert by_name["gas"] == list(_long())
        assert by_name["wind"] == list(reversed(_long()))


class TestPartitions:
    def test_a_partition_is_named_for_its_component_type_and_attribute(self) -> None:
        split = split_long_series(_network(_parameter("p", _long())))

        paths = encode_partitions(split.rows)

        assert list(paths) == ["component_type=Generator/attribute=p/data_0.parquet"]

    def test_each_attribute_gets_its_own_partition(self) -> None:
        split = split_long_series(
            _network(_parameter("p", _long()), _parameter("p_max_pu", _long()))
        )

        paths = encode_partitions(split.rows)

        assert sorted(paths) == [
            "component_type=Generator/attribute=p/data_0.parquet",
            "component_type=Generator/attribute=p_max_pu/data_0.parquet",
        ]

    def test_the_same_rows_give_the_same_bytes(self) -> None:
        """Load-bearing: git only shares a partition between two versions when the
        bytes match, and nothing fails loudly if they stop matching."""
        split = split_long_series(_network(_parameter("p", _long())))

        assert encode_partitions(split.rows) == encode_partitions(split.rows)

    def test_an_untouched_partition_is_byte_identical_across_two_versions(self) -> None:
        inputs = _parameter("p_max_pu", _long())
        first = split_long_series(_network(inputs))
        second = split_long_series(_network(inputs, _parameter("p", _long())))

        shared = "component_type=Generator/attribute=p_max_pu/data_0.parquet"
        assert encode_partitions(first.rows)[shared] == encode_partitions(second.rows)[shared]

    def test_no_partitions_when_nothing_is_long(self) -> None:
        split = split_long_series(_network(_parameter("p_max_pu", _short())))

        assert encode_partitions(split.rows) == {}


@pytest.mark.parametrize(
    "length", [DEFAULT_MAX_INLINE_SERIES_LENGTH, DEFAULT_MAX_INLINE_SERIES_LENGTH + 1]
)
def test_the_threshold_is_where_the_form_changes(length: int) -> None:
    values = tuple(float(each) for each in range(length))

    split = split_long_series(_network(_parameter("p", values)))

    expected = "inline" if length <= DEFAULT_MAX_INLINE_SERIES_LENGTH else "parquet"
    assert split.document["parameters"][0]["form"] == expected


class TestTheRoundTripAnAdapterMakes:
    def test_a_long_series_survives_the_parquet_it_was_written_to(self) -> None:
        split = split_long_series(_network(_parameter("p", _long())))

        rows = decode_partitions(encode_partitions(split.rows))
        restored = restore_long_series(split.document, rows)

        assert restored["parameters"][0]["values"] == list(_long())

    def test_a_document_holding_both_forms_comes_back_whole(self) -> None:
        split = split_long_series(
            _network(_parameter("p", _long()), _parameter("p_max_pu", _short()))
        )

        rows = decode_partitions(encode_partitions(split.rows))
        restored = restore_long_series(split.document, rows)

        by_attribute = {each["attribute"]: each["values"] for each in restored["parameters"]}
        assert by_attribute["p"] == list(_long())
        assert by_attribute["p_max_pu"] == [0.1, 0.2, 0.3]

    def test_a_series_held_at_coordinates_keeps_its_own_numbers(self) -> None:
        first = _parameter("CapacityFactor", _long())
        first["coordinates"] = [["region", "north"]]
        second = _parameter("CapacityFactor", tuple(reversed(_long())))
        second["coordinates"] = [["region", "south"]]
        split = split_long_series(_network(first, second))

        rows = decode_partitions(encode_partitions(split.rows))
        restored = restore_long_series(split.document, rows)

        by_region = {each["coordinates"][0][1]: each["values"] for each in restored["parameters"]}
        assert by_region["north"] == list(_long())
        assert by_region["south"] == list(reversed(_long()))


class TestAgainstWhatANetworkActuallySerialises:
    """The hand-built dicts above are a convenience, and they hid a bug: a real
    ``Parameter`` omits ``value_kind`` when it is the default, so a check comparing it
    to "series" matched nothing the app ever wrote. These go through the serialiser."""

    def _network_with(self, values: tuple[float, ...]) -> dict[str, Any]:
        import tz_ps_pypsa  # noqa: F401  registers the framework the components need

        network = NetworkModel(name="baseline", framework_name="pypsa")
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network.model_dump(mode="json")

    def test_a_real_long_series_is_split(self) -> None:
        split = split_long_series(self._network_with(_long()))

        assert split.document["parameters"][0]["form"] == "parquet"
        assert split.rows

    def test_a_real_short_series_stays_inline(self) -> None:
        split = split_long_series(self._network_with(_short()))

        assert split.document["parameters"][0]["form"] == "inline"
        assert split.rows == []

    def test_a_real_long_series_round_trips(self) -> None:
        split = split_long_series(self._network_with(_long()))

        rows = decode_partitions(encode_partitions(split.rows))
        restored = restore_long_series(split.document, rows)

        assert restored["parameters"][0]["values"] == list(_long())
