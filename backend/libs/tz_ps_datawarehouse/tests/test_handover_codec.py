"""The two objects a handover holds, as the warehouse writes and reads them."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from tz_ps_datawarehouse.adapters.outbound._handover_codec import (
    HANDOVER_INLINE_LIMIT,
    read_topology,
    write_both_objects,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    StoredSeries,
    build_version_to_write,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import FloatArray, ObjectKey, SeriesIdentity
from tz_ps_models.float_array import build_float_array
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

TOPOLOGY = ObjectKey("handover/job-1/0/input/topology.json")

SERIES = ObjectKey("handover/job-1/0/input/series.parquet")


@pytest.fixture()
def store() -> InMemoryObjectStore:
    return InMemoryObjectStore()


@pytest.fixture()
def handover(store: InMemoryObjectStore) -> NetworkHandover:
    return NetworkHandover(store, topology=TOPOLOGY, series=SERIES)


@pytest.fixture()
def limits(tmp_path: Path) -> DuckdbLimits:
    return DuckdbLimits.build_default(tmp_path)


@pytest.fixture()
def dataset(tmp_path: Path, limits: DuckdbLimits) -> StoredSeries:
    return StoredSeries(tmp_path / "series", limits)


def _parameter(attribute: str, values: list[float], **extra: Any) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        "component_name": "gas",
        "attribute": attribute,
        "values": values,
        **extra,
    }


def _document(parameters: list[dict[str, Any]]) -> dict[str, Any]:
    return {"name": "n", "project_name": "p", "framework_name": "fw", "parameters": parameters}


def _rows_in(handover: NetworkHandover, limits: DuckdbLimits) -> list[tuple[Any, ...]]:
    import duckdb
    from tz_ps_duckdb_filesystem import SERIES_URL as SERIES_PATH
    from tz_ps_duckdb_filesystem import StoredObjectFileSystem

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            f"SELECT component_type, component_name, attribute, timestep_index, value "
            f"FROM read_parquet('{SERIES_PATH}') ORDER BY attribute, timestep_index"
        ).fetchall()
    return list(found)


class TestTheSplitTheHandoverMakes:
    """The handover's format is fixed: no series stays in the document, whatever its
    length."""

    def test_a_short_series_still_leaves_the_document(self) -> None:
        version_to_write = build_version_to_write(
            _document([_parameter("p_max_pu", [1.0, 2.0])]), 0
        )

        assert "values" not in version_to_write.document["parameters"][0]
        assert version_to_write.document["parameters"][0]["form"] == "parquet"

    def test_a_constant_stays_in_the_document(self) -> None:
        constant = _parameter("p_nom", [42.0], value_kind="constant")

        version_to_write = build_version_to_write(_document([constant]), HANDOVER_INLINE_LIMIT)

        assert version_to_write.document["parameters"][0]["values"] == [42.0]
        assert version_to_write.series_values == {}

    def test_a_curve_stays_in_the_document(self) -> None:
        curve = _parameter("capital_cost", [0.0, 0.6], value_kind="curve", x_values=[0.0, 1.0])

        version_to_write = build_version_to_write(_document([curve]), HANDOVER_INLINE_LIMIT)

        assert version_to_write.document["parameters"][0]["values"] == [0.0, 0.6]
        assert version_to_write.series_values == {}


class TestWritingAHandover:
    def test_the_topology_holds_the_document_without_its_series(
        self, handover: NetworkHandover, dataset: StoredSeries, limits: DuckdbLimits
    ) -> None:
        write_both_objects(
            handover, _document([_parameter("p_max_pu", [1.0, 2.0])]), dataset, limits
        )

        written = read_topology(handover)

        assert "values" not in written["parameters"][0]
        assert written["name"] == "n"

    def test_a_series_the_version_keeps_as_parquet_reaches_the_handover(
        self, handover: NetworkHandover, dataset: StoredSeries, limits: DuckdbLimits
    ) -> None:
        # The stored version holds this one in its own partitions, not in its document.
        dataset.write({SeriesIdentity("Generator", "gas", "p_set"): np.arange(3.0)})
        document = _document([_parameter("p_set", [], form="parquet", length=3)])
        document["parameters"][0].pop("values")

        write_both_objects(handover, document, dataset, limits)

        assert _rows_in(handover, limits) == [
            ("Generator", "gas", "p_set", 0, 0.0),
            ("Generator", "gas", "p_set", 1, 1.0),
            ("Generator", "gas", "p_set", 2, 2.0),
        ]

    def test_both_forms_arrive_together(
        self, handover: NetworkHandover, dataset: StoredSeries, limits: DuckdbLimits
    ) -> None:
        dataset.write({SeriesIdentity("Generator", "gas", "p_set"): np.array([9.0])})
        stored = _parameter("p_set", [], form="parquet", length=1)
        stored.pop("values")

        write_both_objects(
            handover, _document([stored, _parameter("p_max_pu", [1.0])]), dataset, limits
        )

        assert _rows_in(handover, limits) == [
            ("Generator", "gas", "p_max_pu", 0, 1.0),
            ("Generator", "gas", "p_set", 0, 9.0),
        ]

    def test_the_document_it_was_given_is_not_changed(
        self, handover: NetworkHandover, dataset: StoredSeries, limits: DuckdbLimits
    ) -> None:
        document = _document([_parameter("p_max_pu", [1.0, 2.0])])

        write_both_objects(handover, document, dataset, limits)

        assert document["parameters"][0]["values"] == [1.0, 2.0]


class TestDiscardingAHandover:
    def test_it_removes_both_objects(
        self, handover: NetworkHandover, dataset: StoredSeries, limits: DuckdbLimits
    ) -> None:
        write_both_objects(handover, _document([]), dataset, limits)

        handover.discard()

        with pytest.raises(Exception, match="topology"):
            handover.open_topology_for_read()

    def test_discarding_twice_raises_nothing(self, handover: NetworkHandover) -> None:
        handover.discard()
        handover.discard()


class _Lengths:
    """A ParquetSeriesReader stand-in, holding only what
    build_version_with_incoming_series asks for."""

    max_inline_length: int | None = None

    def __init__(self, handover: NetworkHandover, lengths: dict[Any, int]) -> None:
        self.parquet = handover.series
        self._lengths = lengths

    def read_lengths(self) -> dict[Any, int]:
        return dict(self._lengths)

    def read_incomplete_series(self) -> dict[Any, Any]:
        return {}

    def read_values(self, identities: Any) -> dict[Any, FloatArray]:
        return {identity: build_float_array([1.0, 2.0]) for identity in identities}


def test_a_handover_series_for_a_component_the_parent_dropped_is_not_published(
    store: InMemoryObjectStore,
) -> None:
    # A solve can run while an edit removes or renames a component. A parameter naming a
    # component the document no longer holds saves and then fails to load.
    from tz_ps_datawarehouse.adapters.outbound._series_codec import (
        VersionToWrite,
        build_version_with_incoming_series,
    )

    document: dict[str, Any] = {
        "name": "n",
        "components": [{"component_type": "Generator", "name": "gas"}],
        "parameters": [],
    }
    handover = NetworkHandover(store, topology=TOPOLOGY, series=SERIES)
    reader = _Lengths(
        handover,
        {
            ("Generator", "gas", "p"): 2,
            ("Generator", "wind_that_went_away", "p"): 2,
        },
    )

    version_to_write = build_version_with_incoming_series(
        VersionToWrite(document, {}, None, []), reader
    )

    named = {
        (p["component_type"], p["component_name"]) for p in version_to_write.document["parameters"]
    }
    assert named == {("Generator", "gas")}


def test_a_long_series_the_handover_replaces_leaves_no_rows_behind(
    store: InMemoryObjectStore,
) -> None:
    # build_version_to_write has already taken this series out of the document. Leaving
    # it in series_values writes the old numbers and the handover's into one parquet,
    # under a document declaring a single length.
    from tz_ps_datawarehouse.adapters.outbound._series_codec import (
        VersionToWrite,
        build_version_with_incoming_series,
    )

    document: dict[str, Any] = {
        "name": "n",
        "components": [{"component_type": "Generator", "name": "gas"}],
        "parameters": [],
    }
    stale = {SeriesIdentity("Generator", "gas", "p"): np.array([9.0, 9.0])}
    other = {SeriesIdentity("Generator", "gas", "q"): np.array([9.0])}
    handover = NetworkHandover(store, topology=TOPOLOGY, series=SERIES)
    reader = _Lengths(handover, {("Generator", "gas", "p"): 2})

    version_to_write = build_version_with_incoming_series(
        VersionToWrite(document, {**stale, **other}, None, []), reader
    )

    assert version_to_write.series_values == other


@pytest.mark.parametrize("indexes", [(0, 2), (0, 0), (-1, 1), (-2, -1)])
def test_a_handover_series_with_bad_timestep_indexes_is_refused(
    store: InMemoryObjectStore, indexes: tuple[int, ...], tmp_path: Path
) -> None:
    # lengths() counts rows and values_of() drops the index, so a gap, a duplicate or an
    # index below zero would answer a dense two-value series whose values sit at the wrong
    # timesteps. (-1, 1) holds two distinct indexes whose highest is 1, so only the lowest
    # tells it apart from a sound series.
    import duckdb
    from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
    from tz_ps_datawarehouse.adapters.outbound._series_codec import ParquetSeriesReader
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    handover = NetworkHandover(store, topology=TOPOLOGY, series=SERIES)
    values = ", ".join(f"('Generator', 'gas', 'p', {index}, 1.0)" for index in indexes)
    connection = duckdb.connect()
    connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
    connection.execute(
        "CREATE TABLE s AS SELECT * FROM (VALUES "
        f"{values}) AS t(component_type, component_name, attribute, timestep_index, value)"
    )
    connection.execute(f"COPY s TO {SERIES_URL!r} (FORMAT parquet)")

    with pytest.raises(MisindexedSeriesError, match="gas"):
        ParquetSeriesReader(handover.series, DuckdbLimits.build_default(tmp_path)).read_lengths()


@pytest.mark.parametrize(
    "rows",
    [[(0, "1.0"), (1, "2.0"), (2, "NULL")], [(0, "NULL"), (1, "NULL")]],
    ids=["one-value-short", "no-value-held"],
)
def test_a_handover_series_with_a_null_value_is_not_published(
    store: InMemoryObjectStore, rows: list[tuple[int, str]], tmp_path: Path
) -> None:
    # read_lengths counts the NULL row and read_values skips it, so the version would hold
    # a short inline series, or tag as parquet a series nothing copies.
    import duckdb
    from tz_ps_datawarehouse.adapters.outbound._series_codec import (
        IncompleteSeriesError,
        ParquetSeriesReader,
        VersionToWrite,
        build_version_with_incoming_series,
    )
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    handover = NetworkHandover(store, topology=TOPOLOGY, series=SERIES)
    values = ", ".join(
        f"('Generator', 'gas', 'p', {index}, {value}::DOUBLE)" for index, value in rows
    )
    connection = duckdb.connect()
    connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
    connection.execute(
        "CREATE TABLE s AS SELECT * FROM (VALUES "
        f"{values}) AS t(component_type, component_name, attribute, timestep_index, value)"
    )
    connection.execute(f"COPY s TO {SERIES_URL!r} (FORMAT parquet)")
    document: dict[str, Any] = {
        "name": "n",
        "components": [{"component_type": "Generator", "name": "gas"}],
        "parameters": [],
    }
    reader = ParquetSeriesReader(handover.series, DuckdbLimits.build_default(tmp_path))

    with pytest.raises(IncompleteSeriesError, match="gas"):
        build_version_with_incoming_series(VersionToWrite(document, {}, None, []), reader)


def test_a_reader_scans_the_parquet_once_for_its_lengths_and_its_gaps(
    store: InMemoryObjectStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A write asks one reader for the lengths and then for the incomplete series, and the
    query behind both groups over every row of the object."""
    import duckdb
    from tz_ps_datawarehouse.adapters.outbound import _series_codec
    from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem

    # Arrange
    handover = NetworkHandover(store, topology=TOPOLOGY, series=SERIES)
    connection = duckdb.connect()
    connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
    connection.execute(
        "CREATE TABLE s AS SELECT * FROM (VALUES ('Generator', 'gas', 'p', 0, 1.0), "
        "('Generator', 'gas', 'p', 1, 2.0)) AS t"
        "(component_type, component_name, attribute, timestep_index, value)"
    )
    connection.execute(f"COPY s TO {SERIES_URL!r} (FORMAT parquet)")
    opened: list[None] = []
    opener = _series_codec._open_connection

    def _count_each_opened(*arguments: Any, **keywords: Any) -> Any:
        opened.append(None)
        return opener(*arguments, **keywords)

    monkeypatch.setattr(_series_codec, "_open_connection", _count_each_opened)
    reader = _series_codec.ParquetSeriesReader(
        handover.series, DuckdbLimits.build_default(tmp_path)
    )

    # Act
    lengths = reader.read_lengths()
    incomplete = reader.read_incomplete_series()

    # Assert
    assert lengths == {SeriesIdentity("Generator", "gas", "p"): 2}
    assert incomplete == {}
    assert len(opened) == 1
