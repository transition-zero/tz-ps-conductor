from __future__ import annotations

import math
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path, PurePosixPath
from typing import Any

try:
    import resource
except ImportError:  # Windows has no descriptor limit of this kind.
    resource = None  # type: ignore[assignment]

import duckdb
import numpy as np
import pytest
from tz_ps_datawarehouse.adapters.outbound import _series_codec
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeriesError,
    SeriesToCopy,
    StoredSeries,
    VersionToWrite,
    _calculate_files_to_write,
    _calculate_open_files,
    build_version_to_write,
    parse_stored_network,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import GroupPlan
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    FloatArray,
    NetworkModel,
    Parameter,
    SeriesIdentity,
)

_GAS_P = SeriesIdentity("Generator", "gas", "p")


@pytest.fixture
def dataset(tmp_path: Path) -> StoredSeries:
    return StoredSeries(tmp_path / "series", DuckdbLimits.build_default(tmp_path))


def _list_values(series_values: Mapping[SeriesIdentity, FloatArray]) -> dict[SeriesIdentity, Any]:
    return {identity: values.tolist() for identity, values in series_values.items()}


def _write_then_read(
    dataset: StoredSeries, series_values: Mapping[SeriesIdentity, FloatArray]
) -> dict[SeriesIdentity, FloatArray]:
    dataset.write(series_values)
    return dataset.read()


def _write_rows(dataset: StoredSeries, rows: list[tuple[int, float | None]]) -> None:
    """Rows of the series ``_GAS_P``, laid out as ``StoredSeries.write`` lays them out."""
    values = ", ".join(
        f"('Generator', 'gas', 'p', {index}, {'NULL' if value is None else value})"
        for index, value in rows
    )
    with duckdb.connect() as connection:
        connection.execute(
            f"COPY (SELECT * FROM (VALUES {values}) AS t(component_type, component_name, "
            "attribute, timestep_index, value)) "
            f"TO '{dataset.location.as_posix()}' "
            "(FORMAT PARQUET, PARTITION_BY (component_type, attribute))"
        )


def _write_rows_by_duckdb(location: Path, identity: SeriesIdentity) -> None:
    """One row of ``identity``, written by DuckDB's own ``PARTITION_BY``."""
    with duckdb.connect() as connection:
        connection.execute(
            "COPY (SELECT ? AS component_type, ? AS component_name, ? AS attribute, "
            "0 AS timestep_index, 1.0 AS value) "
            f"TO '{location.as_posix()}' "
            "(FORMAT PARQUET, PARTITION_BY (component_type, attribute))",
            list(identity),
        )


def _list_held_values(network: NetworkModel, component_name: str, attribute: str) -> list[float]:
    component = network.find_component(
        ComponentKey(name=component_name, component_type="Generator")
    )
    assert component is not None
    (held,) = (parameter for parameter in component.parameters if parameter.attribute == attribute)
    values: list[float] = held.values.tolist()
    return values


def _parameter(attribute: str, values: tuple[float, ...], **identity: str) -> dict[str, Any]:
    return {
        "component_type": identity.get("component_type", "Generator"),
        "component_name": identity.get("component_name", "gas"),
        "attribute": attribute,
        "value_kind": "series",
        "values": list(values),
    }


def _network(*parameters: dict[str, Any]) -> dict[str, Any]:
    """On a framework nothing registers, so each attribute loads as a generic one."""
    names = sorted({str(parameter["component_name"]) for parameter in parameters})
    return {
        "name": "baseline",
        "framework_name": "unregistered",
        "timesteps": ["t1", "t2"],
        "components": [{"component_type": "Generator", "name": name} for name in names],
        "parameters": list(parameters),
    }


_LONG_LENGTH = 513
"""More values than a test can read at a glance, so a write that reorders or truncates one
shows up."""


def _long() -> tuple[float, ...]:
    return tuple(float(index) for index in range(_LONG_LENGTH))


def _short() -> tuple[float, ...]:
    return (0.1, 0.2, 0.3)


_KEEPS_A_SHORT_SERIES = 512
"""An inline limit a deployment may set. The default keeps no series in the document, so a
test of the inline form names the limit it needs."""


_ONLY_WITH_A_DESCRIPTOR_LIMIT = pytest.mark.skipif(
    resource is None, reason="Windows has no descriptor limit of this kind."
)


class TestSplitting:
    def test_a_short_series_keeps_its_numbers_in_the_document(self) -> None:
        version_to_write = build_version_to_write(
            _network(_parameter("p_max_pu", _short())), _KEEPS_A_SHORT_SERIES
        )

        held = version_to_write.document["parameters"][0]
        assert held["values"] == [0.1, 0.2, 0.3]
        assert held["form"] == "inline"

    def test_a_long_series_leaves_its_numbers_behind(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        held = version_to_write.document["parameters"][0]
        assert "values" not in held
        assert held["form"] == "parquet"
        assert held["length"] == len(_long())

    def test_a_constant_is_never_split(self) -> None:
        constant = _parameter("p_nom", (100.0,))
        constant["value_kind"] = "constant"

        version_to_write = build_version_to_write(_network(constant))

        assert version_to_write.document["parameters"][0]["values"] == [100.0]

    def test_the_document_it_was_given_is_not_changed(self) -> None:
        # Arrange
        original = _network(_parameter("p", _long()), _parameter("p_max_pu", _short()))
        before = deepcopy(original)

        # Act
        build_version_to_write(original)

        # Assert
        assert original == before


class TestRestoring:
    def test_a_long_series_comes_back(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        restored = parse_stored_network(version_to_write.document, version_to_write.series_values)

        assert _list_held_values(restored, "gas", "p") == list(_long())

    def test_a_document_with_no_form_tag_reads_as_inline(self) -> None:
        """Every series stored before the tag existed, which is why a missing one
        cannot mean anything else."""
        untagged = _network(_parameter("p_max_pu", _short()))

        restored = parse_stored_network(untagged, {})

        assert _list_held_values(restored, "gas", "p_max_pu") == [0.1, 0.2, 0.3]

    def test_a_partition_that_lost_its_rows_is_refused(self) -> None:
        """A half-written save leaves the document naming a partition that is gone.
        Reading it as an empty series would drop the numbers and report nothing."""
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        with pytest.raises(IncompleteSeriesError):
            parse_stored_network(version_to_write.document, {})

    def test_a_partition_holding_too_few_rows_is_refused(self) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))
        short = {_GAS_P: version_to_write.series_values[_GAS_P][:-1]}

        with pytest.raises(IncompleteSeriesError):
            parse_stored_network(version_to_write.document, short)

    def test_two_components_keep_their_own_series(self) -> None:
        first = _parameter("p", _long(), component_name="gas")
        second = _parameter("p", tuple(reversed(_long())), component_name="wind")
        version_to_write = build_version_to_write(_network(first, second))

        restored = parse_stored_network(version_to_write.document, version_to_write.series_values)

        assert _list_held_values(restored, "gas", "p") == list(_long())
        assert _list_held_values(restored, "wind", "p") == list(reversed(_long()))


class TestPartitions:
    def test_a_partition_is_named_for_its_component_type_and_attribute(
        self, dataset: StoredSeries
    ) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        dataset.write(version_to_write.series_values)

        assert [dataset.build_relative_name(path) for path in dataset.list_files()] == [
            "component_type=Generator/attribute=p/group_0_of_1_0.parquet"
        ]

    def test_a_second_write_replaces_what_the_first_left(self, dataset: StoredSeries) -> None:
        """A version's partitions are written together, so one left over from the write
        before would be read as part of this version."""
        dataset.write(build_version_to_write(_network(_parameter("p", _long()))).series_values)

        dataset.write(
            build_version_to_write(_network(_parameter("p_max_pu", _long()))).series_values
        )

        assert [dataset.build_relative_name(path) for path in dataset.list_files()] == [
            "component_type=Generator/attribute=p_max_pu/group_0_of_1_0.parquet"
        ]

    def test_each_part_of_a_group_is_a_file_of_its_own(
        self, dataset: StoredSeries, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A part bounds what a write holds in memory, so a group longer than one part is
        written as several files."""
        # Arrange
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._series_view.PART_VALUE_COUNT", 7
        )
        series_values = {
            SeriesIdentity("Generator", name, "p"): np.arange(9, dtype=np.float64)
            for name in ("gas", "wind")
        }

        # Act
        written = _write_then_read(dataset, series_values)

        # Assert
        assert [dataset.build_relative_name(path) for path in dataset.list_files()] == [
            f"component_type=Generator/attribute=p/group_0_of_1_{number}.parquet"
            for number in range(3)
        ]
        assert _list_values(written) == _list_values(series_values)

    def test_a_partition_is_named_as_duckdb_names_it(
        self, dataset: StoredSeries, tmp_path: Path
    ) -> None:
        # Arrange
        identity = SeriesIdentity("Odd/Type é", "gas", "p max=pu%+~")
        _write_rows_by_duckdb(tmp_path / "by_duckdb", identity)

        # Act
        dataset.write({identity: np.array(_long())})

        # Assert
        (by_duckdb,) = (tmp_path / "by_duckdb").rglob("*.parquet")
        assert [
            PurePosixPath(dataset.build_relative_name(path)).parent.as_posix()
            for path in dataset.list_files()
        ] == [by_duckdb.parent.relative_to(tmp_path / "by_duckdb").as_posix()]

    def test_no_partitions_when_nothing_is_long(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(
            _network(_parameter("p_max_pu", _short())), _KEEPS_A_SHORT_SERIES
        )

        dataset.write(version_to_write.series_values)

        assert dataset.list_files() == []

    def test_reading_a_location_nothing_was_written_to_gives_no_series(
        self, dataset: StoredSeries
    ) -> None:
        assert dataset.read() == {}


@pytest.mark.parametrize("length", [_KEEPS_A_SHORT_SERIES, _KEEPS_A_SHORT_SERIES + 1])
def test_the_threshold_is_where_the_form_changes(length: int) -> None:
    values = tuple(float(index) for index in range(length))

    version_to_write = build_version_to_write(
        _network(_parameter("p", values)), _KEEPS_A_SHORT_SERIES
    )

    expected = "inline" if length <= _KEEPS_A_SHORT_SERIES else "parquet"
    assert version_to_write.document["parameters"][0]["form"] == expected


def test_the_default_threshold_keeps_no_series_in_the_document() -> None:
    version_to_write = build_version_to_write(_network(_parameter("p", _short())))

    assert version_to_write.document["parameters"][0]["form"] == "parquet"


class TestTheRoundTripAnAdapterMakes:
    def test_a_long_series_survives_the_parquet_it_was_written_to(
        self, dataset: StoredSeries
    ) -> None:
        version_to_write = build_version_to_write(_network(_parameter("p", _long())))

        restored = parse_stored_network(
            version_to_write.document, _write_then_read(dataset, version_to_write.series_values)
        )

        assert _list_held_values(restored, "gas", "p") == list(_long())

    def test_a_document_holding_both_forms_comes_back_whole(self, dataset: StoredSeries) -> None:
        version_to_write = build_version_to_write(
            _network(_parameter("p", _long()), _parameter("p_max_pu", _short()))
        )

        restored = parse_stored_network(
            version_to_write.document, _write_then_read(dataset, version_to_write.series_values)
        )

        assert _list_held_values(restored, "gas", "p") == list(_long())
        assert _list_held_values(restored, "gas", "p_max_pu") == [0.1, 0.2, 0.3]

    def test_every_value_of_several_series_is_written_as_given(self, dataset: StoredSeries) -> None:
        # Arrange
        series_values = {
            SeriesIdentity(*identity): np.arange(float(_LONG_LENGTH)) / 7 - offset
            for offset, identity in enumerate(
                [
                    ("Generator", "gas", "p_max_pu"),
                    ("Generator", "wind", "p_max_pu"),
                    ("Generator", "gas", "marginal_cost"),
                    ("Load", "city", "p_set"),
                ]
            )
        }

        # Act
        written = _write_then_read(dataset, series_values)

        # Assert
        assert _list_values(written) == _list_values(series_values)

    def test_series_that_cross_the_boundary_of_a_part_are_written_whole(
        self, dataset: StoredSeries, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._series_view.PART_VALUE_COUNT", 7
        )
        series_values = {
            SeriesIdentity("Generator", f"gen_{length}", "p"): np.arange(length, dtype=np.float64)
            + length / 100
            for length in (5, 11, 3, 16, 7)
        }

        # Act
        written = _write_then_read(dataset, series_values)

        # Assert
        assert _list_values(written) == _list_values(series_values)

    def test_series_that_cross_the_boundary_of_a_read_part_are_read_whole(
        self, dataset: StoredSeries, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        series_values = {
            SeriesIdentity("Generator", f"gen_{length}", "p"): np.arange(length, dtype=np.float64)
            + length / 100
            for length in (5, 11, 3, 16, 7)
        }
        dataset.write(series_values)
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._series_arrays.PART_VALUE_COUNT", 7
        )

        # Act
        read = dataset.read()

        # Assert
        assert _list_values(read) == _list_values(series_values)

    def test_a_read_gives_read_only_float64_arrays(self, dataset: StoredSeries) -> None:
        # Act
        read = _write_then_read(dataset, {_GAS_P: np.array(_long())})

        # Assert
        assert read[_GAS_P].dtype == np.float64
        assert not read[_GAS_P].flags.writeable

    def test_nan_infinity_and_negative_zero_survive_a_write_and_read(
        self, dataset: StoredSeries
    ) -> None:
        # Arrange
        values = (math.nan, math.inf, -math.inf, -0.0, 0.0, 1.5)
        series_values = {SeriesIdentity("Generator", "gas", "p_max_pu"): np.array(values)}

        # Act
        read = _write_then_read(dataset, series_values)[
            SeriesIdentity("Generator", "gas", "p_max_pu")
        ]

        # Assert
        assert math.isnan(read[0])
        assert read[1:].tolist() == list(values[1:])
        assert [math.copysign(1.0, value) for value in read[3:5].tolist()] == [-1.0, 1.0]

    def test_a_nan_survives_at_every_position_of_every_series(self, dataset: StoredSeries) -> None:
        # Arrange
        length = 5
        series_values = {
            SeriesIdentity("Generator", f"gen_{position}", "p_max_pu"): np.array(
                [math.nan if index == position else float(index) for index in range(length)]
            )
            for position in range(length)
        }

        # Act
        read = _write_then_read(dataset, series_values)

        # Assert
        nan_at = sorted(
            (identity.component_name, index)
            for identity, values in read.items()
            for index in np.flatnonzero(np.isnan(values)).tolist()
        )
        assert nan_at == [(f"gen_{position}", position) for position in range(length)]
        assert sum(values.size for values in read.values()) == length * length


@pytest.mark.parametrize("indexes", [(0, 2), (0, 0), (1, 2), (0, 0, 2)])
def test_a_stored_series_with_bad_timestep_indexes_is_refused(
    dataset: StoredSeries, indexes: tuple[int, ...]
) -> None:
    """(0, 0, 2) holds three rows whose lowest index is 0 and highest is 2, so only the
    index it leaves out tells it apart from a sound series."""
    # Arrange
    _write_rows(dataset, [(index, 1.0) for index in indexes])

    # Act and assert
    with pytest.raises(MisindexedSeriesError, match="gas"):
        dataset.read()


def test_a_null_value_is_read_as_absent(dataset: StoredSeries) -> None:
    # Arrange
    _write_rows(dataset, [(0, 1.5), (1, None)])

    # Act
    read = dataset.read()

    # Assert
    assert read[_GAS_P].tolist() == [1.5]


class TestAgainstWhatANetworkActuallySerialises:
    def _network_with(self, values: tuple[float, ...]) -> NetworkModel:
        import tz_ps_pypsa  # noqa: F401  registers the framework the components need

        network = NetworkModel(name="baseline", framework_name="pypsa")
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        return network

    def _split(
        self, values: tuple[float, ...], max_inline_length: int | None = None
    ) -> VersionToWrite:
        network = self._network_with(values)
        return build_version_to_write(
            network.serialize_with_series_lengths(),
            max_inline_length,
            series_values=dict(network.iterate_series_values()),
        )

    def test_a_real_long_series_leaves_as_the_array_the_model_holds(self) -> None:
        network = self._network_with(_long())
        held = dict(network.iterate_series_values())

        version_to_write = build_version_to_write(
            network.serialize_with_series_lengths(), series_values=held
        )

        assert version_to_write.series_values[_GAS_P] is held[_GAS_P]

    def test_a_real_short_series_stays_inline(self) -> None:
        version_to_write = self._split(_short(), _KEEPS_A_SHORT_SERIES)

        assert version_to_write.document["parameters"][0] == {
            "component_type": "Generator",
            "component_name": "gas",
            "attribute": "p",
            "values": [0.1, 0.2, 0.3],
            "form": "inline",
        }
        assert version_to_write.series_values == {}

    def test_a_real_short_series_spells_a_non_finite_number_as_a_string(self) -> None:
        version_to_write = self._split((math.nan, math.inf, -math.inf), _KEEPS_A_SHORT_SERIES)

        held = version_to_write.document["parameters"][0]["values"]
        assert held == ["NaN", "Infinity", "-Infinity"]

    def test_a_real_long_series_keeps_its_tags_in_order(self) -> None:
        version_to_write = self._split(_long())

        assert list(version_to_write.document["parameters"][0].items()) == [
            ("component_type", "Generator"),
            ("component_name", "gas"),
            ("attribute", "p"),
            ("form", "parquet"),
            ("length", len(_long())),
        ]

    def test_a_real_long_series_round_trips(self, dataset: StoredSeries) -> None:
        network = self._network_with(_long())
        held = dict(network.iterate_series_values())
        version_to_write = build_version_to_write(
            network.serialize_with_series_lengths(), series_values=held
        )

        read = _write_then_read(dataset, version_to_write.series_values)

        assert _list_values(read) == _list_values(held)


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
        assert build_version_to_write(self._long_curve(600), 512).series_values == {}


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

    def test_a_limit_of_zero_leaves_it_alone_too(self) -> None:
        """The handover split runs at zero, and must not retag what it cannot count."""
        version_to_write = build_version_to_write(self._already_split(), 0)

        assert version_to_write.document["parameters"][0]["form"] == "parquet"
        assert version_to_write.series_values == {}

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
        assert (
            version_to_write.series_values[SeriesIdentity("Generator", "gas", "p_set")].size == 600
        )
        assert version_to_write.series_to_copy_from_previous_version == []


class TestTheFilesAReadOpens:
    """``north`` lies in group 1 of a partition split into two files."""

    _NORTH = SeriesIdentity("Load", "north", "p_set")

    def _write_group_file(
        self, dataset: StoredSeries, group: int, rows: str, attribute: str = "p_set"
    ) -> Path:
        file = (
            dataset.location
            / f"component_type=Load/attribute={attribute}"
            / f"group_{group}_of_2_0.parquet"
        )
        file.parent.mkdir(parents=True, exist_ok=True)
        with duckdb.connect() as connection:
            connection.execute(
                "COPY (SELECT * FROM (VALUES "
                f"{rows}) AS t(component_name, timestep_index, value)) "
                f"TO '{file.as_posix()}' (FORMAT parquet)"
            )
        return file

    def test_a_sound_group_file_is_the_one_file_opened(self, dataset: StoredSeries) -> None:
        held = self._write_group_file(dataset, 1, "('north', 0, 1.0), ('north', 1, 3.0)")
        self._write_group_file(dataset, 0, "('west', 0, 5.0), ('west', 1, 7.0)")

        assert dataset.list_files_holding({self._NORTH: 2}) == [held]

    @pytest.mark.parametrize(
        "damaged_row",
        [
            pytest.param("('north', NULL::BIGINT, 99.0)", id="no index"),
            pytest.param("('north', 1, NULL::DOUBLE)", id="no value"),
            pytest.param("('north', 2, 99.0)", id="past its length"),
        ],
    )
    def test_a_group_file_without_every_index_of_the_series_is_not_read_alone(
        self, dataset: StoredSeries, damaged_row: str
    ) -> None:
        damaged = self._write_group_file(dataset, 1, f"('north', 0, 1.0), {damaged_row}")
        other = self._write_group_file(dataset, 0, "('north', 1, 3.0), ('west', 0, 5.0)")

        assert sorted(dataset.list_files_holding({self._NORTH: 2})) == sorted([damaged, other])

    @pytest.mark.parametrize(
        ("damaged_rows", "length"),
        [
            pytest.param("('north', 0, 1.0), ('north', 0, 5.0), ('north', 2, 3.0)", 3, id="one"),
            pytest.param(
                "('north', 0, 1.0), ('north', 1, 5.0), ('north', 1, 7.0), "
                "('north', 4, 3.0), ('north', 4, 9.0)",
                5,
                id="two that balance",
            ),
        ],
    )
    def test_a_group_file_that_repeats_an_index_in_place_of_another_is_not_read_alone(
        self, dataset: StoredSeries, damaged_rows: str, length: int
    ) -> None:
        """The row count, the lowest index and the highest index match a whole series in
        both files, and the second holds as many indexes below as above."""
        damaged = self._write_group_file(dataset, 1, damaged_rows)
        other = self._write_group_file(dataset, 0, "('north', 2, 9.0), ('west', 0, 5.0)")

        assert sorted(dataset.list_files_holding({self._NORTH: length})) == sorted([damaged, other])

    def test_a_group_file_whose_index_is_not_a_whole_number_is_not_read_alone(
        self, dataset: StoredSeries
    ) -> None:
        """0, 0.5 and 2 count as three rows over three indexes, and the lowest and the
        highest read as a whole series of 3 once rounded."""
        damaged = self._write_group_file(
            dataset, 1, "('north', 0, 1.0), ('north', 0.5, 5.0), ('north', 2, 3.0)"
        )
        other = self._write_group_file(dataset, 0, "('north', 1, 9.0), ('west', 0, 5.0)")

        assert sorted(dataset.list_files_holding({self._NORTH: 3})) == sorted([damaged, other])

    def test_a_check_that_outgrows_its_memory_reads_the_whole_partition(
        self, dataset: StoredSeries, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        held = self._write_group_file(dataset, 1, "('north', 0, 1.0), ('north', 1, 3.0)")
        other = self._write_group_file(dataset, 0, "('west', 0, 5.0), ('west', 1, 7.0)")

        def refuse(*arguments: Any) -> dict[SeriesIdentity, Any]:
            raise duckdb.OutOfMemoryException("the check outgrew its memory limit")

        monkeypatch.setattr(StoredSeries, "_read_held_indexes", refuse)

        assert sorted(dataset.list_files_holding({self._NORTH: 2})) == sorted([held, other])

    def test_a_damaged_partition_leaves_another_partition_at_its_group_file(
        self, dataset: StoredSeries
    ) -> None:
        damaged = self._write_group_file(dataset, 1, "('north', 0, 1.0)")
        other = self._write_group_file(dataset, 0, "('north', 1, 3.0), ('west', 0, 5.0)")
        sound = self._write_group_file(dataset, 1, "('north', 0, 1.0), ('north', 1, 3.0)", "q_set")
        self._write_group_file(dataset, 0, "('west', 0, 5.0), ('west', 1, 7.0)", "q_set")
        lengths = {self._NORTH: 2, SeriesIdentity("Load", "north", "q_set"): 2}

        assert sorted(dataset.list_files_holding(lengths)) == sorted([damaged, other, sound])

    def test_an_attribute_that_reads_as_a_date_is_matched_as_written(
        self, dataset: StoredSeries
    ) -> None:
        """DuckDB would read the folder value ``2026-1-1`` as the date ``2026-01-01``."""
        held = self._write_group_file(
            dataset, 1, "('north', 0, 1.0), ('north', 1, 3.0)", "2026-1-1"
        )
        self._write_group_file(dataset, 0, "('west', 0, 5.0), ('west', 1, 7.0)", "2026-1-1")

        found = dataset.list_files_holding({SeriesIdentity("Load", "north", "2026-1-1"): 2})

        assert found == [held]

    def test_a_group_file_outside_the_partition_folders_is_read(
        self, dataset: StoredSeries
    ) -> None:
        """A file outside the hive layout names no partition, so a read cannot tell which
        series it holds."""
        flat = dataset.location / "group_0_of_2_0.parquet"
        flat.parent.mkdir(parents=True, exist_ok=True)
        with duckdb.connect() as connection:
            connection.execute(
                "COPY (SELECT 'Load' AS component_type, 'north' AS component_name, "
                "'p_set' AS attribute, range AS timestep_index, 1.0 AS value FROM range(2)) "
                f"TO '{flat.as_posix()}' (FORMAT parquet)"
            )

        assert dataset.list_files_holding({self._NORTH: 2}) == [flat]


def _list_codecs(dataset: StoredSeries) -> list[str]:
    with duckdb.connect() as connection:
        return sorted(
            {
                str(row[0])
                for file in dataset.list_files()
                for row in connection.execute(
                    f"SELECT DISTINCT compression FROM parquet_metadata('{file.as_posix()}')"
                ).fetchall()
            }
        )


class TestStoredSeriesCompression:
    def test_a_written_file_is_compressed_with_zstd(self, dataset: StoredSeries) -> None:
        # Act
        dataset.write({_GAS_P: np.array([1.0, 2.0, 3.0])})

        # Assert
        assert _list_codecs(dataset) == ["ZSTD"]

    def test_a_file_an_earlier_release_wrote_with_snappy_still_reads(
        self, dataset: StoredSeries
    ) -> None:
        # Arrange
        _write_rows(dataset, [(0, 1.0), (1, 2.0)])

        # Act
        values = dataset.read()

        # Assert
        assert _list_codecs(dataset) == ["SNAPPY"]
        assert _list_values(values) == {_GAS_P: [1.0, 2.0]}


class TestTheOpenFilesOfASave:
    def test_a_save_over_more_groups_than_duckdb_holds_open_writes_one_file_for_each_group(
        self, dataset: StoredSeries, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        monkeypatch.setattr(f"{_CODEC}._PARTITION_FLUSH_ROWS", _FLUSH_ROWS)
        _hold_the_write_to_one_thread(monkeypatch)
        parent, plan, series_values = _build_parent_over_many_groups(tmp_path)
        changed, *carried = series_values

        # Act
        dataset.write(
            {changed: np.arange(_VALUES_FOR_EACH_SERIES, dtype=np.float64)},
            copy_from_previous_version=SeriesToCopy(parquet=parent, series=carried),
            group_plan=plan,
        )

        # Assert
        assert len(dataset.list_files()) == _MANY_GROUPS

    def test_a_save_with_no_plan_leaves_the_limit_alone(
        self, dataset: StoredSeries, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        statements = _record_the_statements(monkeypatch)
        parent, _, series_values = _build_parent_over_many_groups(tmp_path)
        changed, *carried = series_values

        # Act
        dataset.write(
            {changed: np.arange(_VALUES_FOR_EACH_SERIES, dtype=np.float64)},
            copy_from_previous_version=SeriesToCopy(parquet=parent, series=carried),
        )

        # Assert
        assert [one for one in statements if one.startswith("COPY")]
        assert not [one for one in statements if "partitioned_write_max_open_files" in one]


class TestTheOpenFileLimit:
    def test_a_plan_asks_for_one_writer_for_each_file_it_writes(self) -> None:
        plan = GroupPlan(
            groups={
                SeriesIdentity("Generator", "gas", "p"): 0,
                SeriesIdentity("Generator", "wind", "p"): 1,
                SeriesIdentity("Generator", "solar", "p"): 1,
                SeriesIdentity("Load", "town", "p_set"): 0,
            },
            counts={("Generator", "p"): 2, ("Load", "p_set"): 1},
        )

        assert _calculate_files_to_write(plan, list(plan.groups)) == 3

    def test_a_series_the_plan_does_not_name_shares_group_zero(self) -> None:
        plan = GroupPlan(
            groups={SeriesIdentity("Generator", "wind", "p"): 0},
            counts={("Generator", "p"): 1},
        )

        assert _calculate_files_to_write(plan, [_GAS_P, *plan.groups]) == 1

    @_ONLY_WITH_A_DESCRIPTOR_LIMIT
    def test_a_plan_above_the_budget_keeps_half_the_soft_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Each open writer holds a file descriptor, so a plan the process has no
        descriptors for splits some groups rather than losing the save."""
        # Arrange
        _hold_the_descriptor_limit_to(monkeypatch, 256)
        plan = _build_plan_over_groups(300)

        # Act, Assert
        assert _calculate_open_files(plan, list(plan.groups)) == 128

    @_ONLY_WITH_A_DESCRIPTOR_LIMIT
    def test_the_limit_never_goes_under_duckdbs_own(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        _hold_the_descriptor_limit_to(monkeypatch, 128)
        plan = _build_plan_over_groups(300)

        # Act, Assert
        assert _calculate_open_files(plan, list(plan.groups)) == 100

    @_ONLY_WITH_A_DESCRIPTOR_LIMIT
    def test_an_unlimited_process_keeps_the_count_its_plan_asks_for(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Linux spells an unlimited soft limit as -1, which halves to a budget under one
        file."""
        # Arrange
        monkeypatch.setattr(resource, "RLIM_INFINITY", -1)
        _hold_the_descriptor_limit_to(monkeypatch, -1)
        plan = _build_plan_over_groups(300)

        # Act, Assert
        assert _calculate_open_files(plan, list(plan.groups)) == 300


def _hold_the_descriptor_limit_to(monkeypatch: pytest.MonkeyPatch, soft: int) -> None:
    monkeypatch.setattr(resource, "getrlimit", lambda _: (soft, soft))


def _record_the_statements(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    statements: list[str] = []
    _wrap_the_openers(monkeypatch, lambda connection: _RecordingConnection(connection, statements))
    return statements


def _hold_the_write_to_one_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    """DuckDB's partitioned write splits its rows over its threads, and one thread leaves
    the rows of each group spread over the whole stream, as a hash over thousands does."""

    def hold(connection: Any) -> Any:
        connection.execute("SET threads = 1")
        return connection

    _wrap_the_openers(monkeypatch, hold)


def _wrap_the_openers(monkeypatch: pytest.MonkeyPatch, wrap: Callable[[Any], Any]) -> None:
    for name in ("open_series_connection", "_open_connection"):
        monkeypatch.setattr(
            f"{_CODEC}.{name}",
            _build_wrapping_opener(getattr(_series_codec, name), wrap),
        )


def _build_wrapping_opener(opener: Any, wrap: Callable[[Any], Any]) -> Callable[..., Any]:
    @contextmanager
    def open_and_wrap(*arguments: Any, **keywords: Any) -> Iterator[Any]:
        with opener(*arguments, **keywords) as connection:
            yield wrap(connection)

    return open_and_wrap


class _RecordingConnection:
    def __init__(self, connection: Any, statements: list[str]) -> None:
        self._connection = connection
        self._statements = statements

    def execute(self, statement: str, *arguments: Any) -> Any:
        self._statements.append(statement)
        return self._connection.execute(statement, *arguments)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)


_CODEC = "tz_ps_datawarehouse.adapters.outbound._series_codec"

_MANY_GROUPS = 101
"""One more group than DuckDB holds open by default."""

_SERIES_FOR_EACH_GROUP = 3
"""A group takes rows at several points of the ``COPY``, so a group whose writer closed
takes rows again."""

_VALUES_FOR_EACH_SERIES = 50

_FLUSH_ROWS = 32
"""The shipped threshold is 122,880 rows, which a test of this size never reaches."""


def _build_parent_over_many_groups(
    tmp_path: Path,
) -> tuple[StoredSeries, GroupPlan, list[SeriesIdentity]]:
    """A parent stored in one file, as a partition stored under a larger target is, and a
    plan that asks for more groups than DuckDB holds open."""
    plan = _build_plan_over_groups(_MANY_GROUPS)
    series_values = {
        identity: np.arange(_VALUES_FOR_EACH_SERIES, dtype=np.float64) for identity in plan.groups
    }
    parent = StoredSeries(tmp_path / "parent", DuckdbLimits.build_default(tmp_path))
    parent.write(series_values)
    return parent, plan, list(series_values)


def _build_plan_over_groups(groups: int) -> GroupPlan:
    identities = [
        SeriesIdentity("Generator", f"generator_{number}", "p")
        for number in range(groups * _SERIES_FOR_EACH_GROUP)
    ]
    return GroupPlan(
        groups={identity: number % groups for number, identity in enumerate(identities)},
        counts={("Generator", "p"): groups},
    )
