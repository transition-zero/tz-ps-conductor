"""A grouped read at the size of the 2019 zonal network: 2,643 generators by 8,760
snapshots, 23.2 million values in parquet."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound import _grouped_values
from tz_ps_datawarehouse.adapters.outbound._grouped_values import read_grouped_values
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import QueryTooLargeError
from tz_ps_models import QueriedValue, QueriedValueKind, ValueQuery, ValueTimeQuery

pytestmark = pytest.mark.slow

GENERATORS, SNAPSHOTS = 2643, 8760

P = QueriedValue(QueriedValueKind.ATTRIBUTE, "p")


@pytest.fixture(scope="module")
def network(tmp_path_factory: pytest.TempPathFactory) -> tuple[dict[str, Any], Path]:
    path = tmp_path_factory.mktemp("zonal") / "series.parquet"
    with duckdb.connect() as connection:
        connection.execute(
            "COPY (SELECT 'Generator' AS component_type, 'g' || g AS component_name, "
            "'p' AS attribute, t::INTEGER AS timestep_index, (g % 7 + t % 24)::DOUBLE AS value "
            f"FROM range({GENERATORS}) AS a(g), range({SNAPSHOTS}) AS b(t)) "
            f"TO '{path.as_posix()}' (FORMAT PARQUET)"
        )
    document = {
        "timesteps": [f"t{index}" for index in range(SNAPSHOTS)],
        "components": [
            {"component_type": "Generator", "name": f"g{g}", "carrier": f"carrier_{g % 12}"}
            for g in range(GENERATORS)
        ],
        "parameters": [
            {
                "component_type": "Generator",
                "component_name": f"g{g}",
                "attribute": "p",
                "form": "parquet",
                "length": SNAPSHOTS,
            }
            for g in range(GENERATORS)
        ],
    }
    return document, path


def _read(network: tuple[dict[str, Any], Path], tmp_path: Path, *keys: str, **time: Any) -> Any:
    document, path = network
    query = ValueQuery("Generator", P, keys, varies_over_time=True, time=ValueTimeQuery(**time))
    return read_grouped_values(
        document, query, DuckdbLimits.build_default(tmp_path), series_files=[path]
    )


def test_a_year_by_carrier_in_daily_buckets_answers_inside_the_limit(
    network: tuple[dict[str, Any], Path], tmp_path: Path
) -> None:
    grouped = _read(
        network, tmp_path, "time", "carrier", bucket_starts=tuple(range(0, SNAPSHOTS, 24))
    )

    assert len(grouped.keys[0].values) == 12
    assert [len(series.values) for series in grouped.series] == [365] * 12


def test_a_year_by_component_at_each_snapshot_is_refused_before_the_main_statement(
    network: tuple[dict[str, Any], Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*arguments: object) -> object:
        raise AssertionError("the main statement ran")

    monkeypatch.setattr(_grouped_values, "_read_combined_rows", refuse)

    with pytest.raises(QueryTooLargeError):
        _read(network, tmp_path, "time", "component")


def test_the_limit_counts_the_groups_components_fall_in_not_every_combination(
    network: tuple[dict[str, Any], Path], tmp_path: Path
) -> None:
    """12 carriers by 2,643 components by 24 snapshots is 761,184 combinations, but each
    component holds one carrier, so the answer is 63,432 numbers."""
    grouped = _read(network, tmp_path, "time", "carrier", "component", offset=4008, limit=24)

    assert len(grouped.series) == GENERATORS
