from __future__ import annotations

from pathlib import Path
from typing import Any

from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirrored_series import (
    holds_every_series_named,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits


def _build_parameter(component_name: str, form: str) -> dict[str, Any]:
    return {
        "component_type": "Generator",
        "component_name": component_name,
        "attribute": "p",
        "form": form,
    }


def _build_stored_series(root: Path) -> StoredSeries:
    partition = root / "series" / "component_type=Generator" / "attribute=p"
    partition.mkdir(parents=True)
    (partition / "part-0.parquet").write_bytes(b"")
    return StoredSeries(root / "series", DuckdbLimits.build_default(root))


def test_a_record_that_sends_more_series_to_parquet_holds_the_document_s_own(
    tmp_path: Path,
) -> None:
    """A record still holds its parent's output series in parquet, which an input write's
    document does not name."""
    document = {"parameters": [_build_parameter("gas", "parquet")]}
    payload = {
        "network": {
            "parameters": [_build_parameter("gas", "parquet"), _build_parameter("coal", "parquet")]
        }
    }
    assert holds_every_series_named(_build_stored_series(tmp_path), payload, document) is True


def test_a_record_that_sends_the_same_series_to_parquet_holds_them(tmp_path: Path) -> None:
    document = {"parameters": [_build_parameter("gas", "parquet")]}
    payload = {"network": {"parameters": [_build_parameter("gas", "parquet")]}}
    assert holds_every_series_named(_build_stored_series(tmp_path), payload, document) is True


def test_a_record_that_holds_in_parquet_a_series_the_document_holds_inline_does_not(
    tmp_path: Path,
) -> None:
    """The kept file and the inline values are read together, so that series would answer
    two values for each index."""
    document = {
        "parameters": [_build_parameter("gas", "parquet"), _build_parameter("coal", "inline")]
    }
    payload = {
        "network": {
            "parameters": [_build_parameter("gas", "parquet"), _build_parameter("coal", "parquet")]
        }
    }
    assert holds_every_series_named(_build_stored_series(tmp_path), payload, document) is False


def test_a_record_that_holds_inline_a_series_the_document_sends_to_parquet_does_not(
    tmp_path: Path,
) -> None:
    document = {"parameters": [_build_parameter("gas", "parquet")]}
    payload = {"network": {"parameters": [_build_parameter("gas", "inline")]}}
    assert holds_every_series_named(_build_stored_series(tmp_path), payload, document) is False
