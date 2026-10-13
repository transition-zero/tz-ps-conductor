from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    _READ_CHUNK_ROWS,
    IncompleteSeriesError,
    Row,
    StoredSeries,
    build_restored_document,
    build_version_to_write,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ComponentModel, NetworkModel, Parameter


@pytest.fixture
def dataset(tmp_path: Path) -> StoredSeries:
    return StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))


def _write_then_read(dataset: StoredSeries, rows: list[Row]) -> list[Row]:
    dataset.write(rows)
    return list(dataset.read())


def _parameter(attribute: str, values: tuple[float, ...], **identity: str) -> dict[str, Any]:
    return {
        "component_type": identity.get("component_type", "Generator"),
        "component_name": identity.get("component_name", "gas"),
        "attribute": attribute,
        "value_kind": "series",
        "values": list(values),
    }


def _network(*parameters: dict[str, Any]) -> dict[str, Any]:
    return {"name": "baseline", "timesteps": ["t1", "t2"], "parameters": list(parameters)}


def _long() -> tuple[float, ...]:
    return tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _short() -> tuple[float, ...]:
    return (0.1, 0.2, 0.3)


class TestSplitting:
    def test_a_short_series_keeps_its_numbers_in_the_document(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p_max_pu", _short())))

        held = version_to_write.document["parameters"][0]
        assert held["values"] == [0.1, 0.2, 0.3]
        assert held["form"] == "inline"

    def test_a_long_series_leaves_its_numbers_behind(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        held = version_to_write.document["parameters"][0]
        assert "values" not in held
        assert held["form"] == "parquet"
        assert held["length"] == len(_long())

    def test_a_long_series_becomes_rows(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        assert len(version_to_write.rows) == len(_long())

    def test_a_constant_is_never_split(self) -> None:
        constant = _parameter("p_nom", (100.0,))
        constant["value_kind"] = "constant"

        version_to_write = build_version_to_write(_network(constant))

        assert version_to_write.document["parameters"][0]["values"] == [100.0]

    def test_the_document_it_was_given_is_not_changed(self) -> None:
        original = _network(_parameter("p", _long()))

        build_version_to_write(original)

        assert original["parameters"][0]["values"] == list(_long())
        assert "form" not in original["parameters"][0]


class TestRestoring:
    def test_a_long_series_comes_back(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        restored = build_restored_document(version_to_write.document, version_to_write.rows)

        assert restored["parameters"][0]["values"] == list(_long())

    def test_a_short_series_is_untouched(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p_max_pu", _short())))

        restored = build_restored_document(version_to_write.document, version_to_write.rows)

        assert restored["parameters"][0]["values"] == [0.1, 0.2, 0.3]

    def test_a_document_with_no_form_tag_reads_as_inline(self) -> None:
        """Every series stored before the tag existed, which is why a missing one
        cannot mean anything else."""
        untagged = _network(_parameter("p_max_pu", _short()))

        restored = build_restored_document(untagged, [])

        assert restored["parameters"][0]["values"] == [0.1, 0.2, 0.3]

    def test_a_partition_that_lost_its_rows_is_refused(self) -> None:
        """A half-written save leaves the document naming a partition that is gone.
        Reading it as an empty series would drop the numbers and report nothing."""
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        with pytest.raises(IncompleteSeriesError):
            build_restored_document(version_to_write.document, [])

    def test_a_partition_holding_too_few_rows_is_refused(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        with pytest.raises(IncompleteSeriesError):
            build_restored_document(version_to_write.document, version_to_write.rows[:-1])

    def test_two_components_keep_their_own_series(self) -> None:
        first = _parameter("p", _long(), component_name="gas")
        second = _parameter("p", tuple(reversed(_long())), component_name="wind")
        version_to_write = build_version_to_write(_network(first, second))

        restored = build_restored_document(version_to_write.document, version_to_write.rows)

        by_name = {
            parameter["component_name"]: parameter["values"] for parameter in restored["parameters"]
        }
        assert by_name["gas"] == list(_long())
        assert by_name["wind"] == list(reversed(_long()))


class TestPartitions:
    def test_a_partition_is_named_for_its_component_type_and_attribute(
        self, dataset: StoredSeries
    ) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        dataset.write(version_to_write.rows)

        assert [dataset.build_relative_name(path) for path in dataset.list_files()] == [
            "component_type=Generator/attribute=p/data_0.parquet"
        ]

    def test_each_attribute_gets_its_own_partition(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(
            _network(_parameter("p", _long()), _parameter("p_max_pu", _long()))
        )

        dataset.write(version_to_write.rows)

        assert sorted(dataset.build_relative_name(path) for path in dataset.list_files()) == [
            "component_type=Generator/attribute=p/data_0.parquet",
            "component_type=Generator/attribute=p_max_pu/data_0.parquet",
        ]

    def test_a_second_write_replaces_what_the_first_left(self, dataset: StoredSeries) -> None:
        """A version's partitions are written together, so one left over from the write
        before would be read as part of this version."""
        dataset.write(build_version_to_write(_network(_parameter("p", _long()))).rows)

        dataset.write(build_version_to_write(_network(_parameter("p_max_pu", _long()))).rows)

        assert [dataset.build_relative_name(path) for path in dataset.list_files()] == [
            "component_type=Generator/attribute=p_max_pu/data_0.parquet"
        ]

    def test_no_partitions_when_nothing_is_long(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p_max_pu", _short())))

        dataset.write(version_to_write.rows)

        assert dataset.list_files() == []

    def test_reading_a_location_nothing_was_written_to_gives_no_rows(
        self, dataset: StoredSeries
    ) -> None:
        assert list(dataset.read()) == []


@pytest.mark.parametrize(
    "length", [DEFAULT_MAX_INLINE_SERIES_LENGTH, DEFAULT_MAX_INLINE_SERIES_LENGTH + 1]
)
def test_the_threshold_is_where_the_form_changes(length: int) -> None:
    values = tuple(float(index) for index in range(length))

    version_to_write = build_version_to_write(_network(_parameter("p", values)))

    expected = "inline" if length <= DEFAULT_MAX_INLINE_SERIES_LENGTH else "parquet"
    assert version_to_write.document["parameters"][0]["form"] == expected


class TestTheRoundTripAnAdapterMakes:
    def test_a_long_series_survives_the_parquet_it_was_written_to(
        self, dataset: StoredSeries
    ) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        restored = build_restored_document(
            version_to_write.document, _write_then_read(dataset, version_to_write.rows)
        )

        assert restored["parameters"][0]["values"] == list(_long())

    def test_a_document_holding_both_forms_comes_back_whole(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(
            _network(_parameter("p", _long()), _parameter("p_max_pu", _short()))
        )

        restored = build_restored_document(
            version_to_write.document, _write_then_read(dataset, version_to_write.rows)
        )

        by_attribute = {
            parameter["attribute"]: parameter["values"] for parameter in restored["parameters"]
        }
        assert by_attribute["p"] == list(_long())
        assert by_attribute["p_max_pu"] == [0.1, 0.2, 0.3]

    def test_every_row_of_several_series_is_written_as_given(self, dataset: StoredSeries) -> None:
        # Arrange
        rows: list[Row] = [
            (component_type, component_name, attribute, index, (index + 1) / 7 - offset)
            for offset, (component_type, component_name, attribute) in enumerate(
                [
                    ("Generator", "gas", "p_max_pu"),
                    ("Generator", "wind", "p_max_pu"),
                    ("Generator", "gas", "marginal_cost"),
                    ("Load", "city", "p_set"),
                ]
            )
            for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1)
        ]

        # Act
        written = _write_then_read(dataset, rows)

        # Assert
        assert sorted(written) == sorted(rows)

    def test_nan_infinity_and_negative_zero_survive_a_write_and_read(
        self, dataset: StoredSeries
    ) -> None:
        # Arrange
        values = (math.nan, math.inf, -math.inf, -0.0, 0.0, 1.5)
        rows: list[Row] = [
            ("Generator", "gas", "p_max_pu", index, value) for index, value in enumerate(values)
        ]

        # Act
        written = sorted(_write_then_read(dataset, rows), key=lambda row: row[3])

        # Assert
        read = [row[4] for row in written]
        assert math.isnan(read[0])
        assert read[1:] == list(values[1:])
        assert [math.copysign(1.0, value) for value in read[3:5]] == [-1.0, 1.0]

    def test_a_read_longer_than_one_chunk_comes_back_whole(self, dataset: StoredSeries) -> None:
        """The read fetches a chunk at a time rather than the whole result, so nothing
        may depend on one fetch holding every row."""
        values = tuple(float(index) for index in range(_READ_CHUNK_ROWS + 1))
        version_to_write = build_version_to_write(_network(_parameter("p", values)))

        restored = build_restored_document(
            version_to_write.document, _write_then_read(dataset, version_to_write.rows)
        )

        assert restored["parameters"][0]["values"] == list(values)


class TestAgainstWhatANetworkActuallySerialises:
    def _network_with(self, values: tuple[float, ...]) -> dict[str, Any]:
        import tz_ps_pypsa  # noqa: F401  registers the framework the components need

        network = NetworkModel(name="baseline", framework_name="pypsa")
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network.model_dump(mode="json")

    def test_a_real_long_series_is_split(self) -> None:
        version_to_write = build_version_to_write(self._network_with(_long()))

        assert version_to_write.document["parameters"][0]["form"] == "parquet"
        assert version_to_write.rows

    def test_a_real_short_series_stays_inline(self) -> None:
        version_to_write = build_version_to_write(self._network_with(_short()))

        assert version_to_write.document["parameters"][0]["form"] == "inline"
        assert version_to_write.rows == []

    def test_a_real_long_series_round_trips(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(self._network_with(_long()))

        restored = build_restored_document(
            version_to_write.document, _write_then_read(dataset, version_to_write.rows)
        )

        assert restored["parameters"][0]["values"] == list(_long())


class TestACurveIsNotASeries:
    """The parquet table is indexed by timestep. A curve is indexed by
    breakpoint, so its values must never be written there: the rows would be
    indistinguishable from a per-timestep series of the same attribute.
    """

    def _long_curve(self, breakpoints: int) -> dict[str, object]:
        return {
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "g",
                    "attribute": "capital_cost",
                    "value_kind": "curve",
                    "x_values": [float(i) for i in range(breakpoints)],
                    "values": [float(i) for i in range(breakpoints)],
                }
            ]
        }

    def test_a_long_curve_stays_in_the_document(self) -> None:
        version_to_write = build_version_to_write(self._long_curve(600), 512)

        parameter = version_to_write.document["parameters"][0]
        assert parameter["form"] == "inline"
        assert len(parameter["values"]) == 600
        assert len(parameter["x_values"]) == 600

    def test_a_long_curve_writes_no_series_rows(self) -> None:
        assert build_version_to_write(self._long_curve(600), 512).rows == []


class TestADocumentThatWasAlreadySplit:
    """A stored document holds no values for a series it sent to parquet. The split runs
    over such a document twice: once when the version was written, and again when a later
    version is authored from it."""

    def _already_split(self) -> dict[str, Any]:
        return {
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "gas",
                    "attribute": "p_max_pu",
                    "form": "parquet",
                    "length": 600,
                }
            ]
        }

    def test_the_form_tag_survives(self) -> None:
        version_to_write = build_version_to_write(self._already_split(), 512)

        assert version_to_write.document["parameters"][0]["form"] == "parquet"

    def test_the_stored_length_survives(self) -> None:
        version_to_write = build_version_to_write(self._already_split(), 512)

        assert version_to_write.document["parameters"][0]["length"] == 600

    def test_it_produces_no_rows(self) -> None:
        """The numbers are not in the document, so none of them can become a row."""
        version_to_write = build_version_to_write(self._already_split(), 512)

        assert version_to_write.rows == []

    def test_it_is_reported_as_carried_forward(self) -> None:
        version_to_write = build_version_to_write(self._already_split(), 512)

        assert version_to_write.series_to_copy_from_previous_version == [
            ("Generator", "gas", "p_max_pu")
        ]

    def test_a_limit_of_zero_leaves_it_alone_too(self) -> None:
        """The handover split runs at zero, and must not retag what it cannot count."""
        version_to_write = build_version_to_write(self._already_split(), 0)

        assert version_to_write.document["parameters"][0]["form"] == "parquet"
        assert version_to_write.rows == []

    def test_a_parameter_holding_its_values_still_splits(self) -> None:
        document = {
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "gas",
                    "attribute": "p_set",
                    "values": [float(index) for index in range(600)],
                }
            ]
        }

        version_to_write = build_version_to_write(document, 512)

        assert version_to_write.document["parameters"][0]["form"] == "parquet"
        assert len(version_to_write.rows) == 600
        assert version_to_write.series_to_copy_from_previous_version == []
