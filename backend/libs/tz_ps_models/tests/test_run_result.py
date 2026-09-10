"""A RunResult carries where the solve wrote its work, and the keys survive JSON."""

from __future__ import annotations

from tz_ps_models import HandoverNetworkLocation, ObjectKey, RunResult


def _location() -> HandoverNetworkLocation:
    return HandoverNetworkLocation(
        network_document=ObjectKey("handover/job-7/1/network.json"),
        series_table=ObjectKey("handover/job-7/1/series.parquet"),
    )


def test_a_location_survives_a_json_round_trip() -> None:
    result = RunResult(location=_location())

    read_back = RunResult.model_validate_json(result.model_dump_json())

    assert read_back.location is not None
    assert read_back.location == result.location
    assert isinstance(read_back.location.network_document, ObjectKey)
    assert isinstance(read_back.location.series_table, ObjectKey)


def test_the_two_keys_are_written_as_plain_strings() -> None:
    result = RunResult(location=_location())

    written = result.model_dump(mode="json")

    assert written["location"] == {
        "network_document": "handover/job-7/1/network.json",
        "series_table": "handover/job-7/1/series.parquet",
    }


def test_a_result_that_names_no_location_stays_valid() -> None:
    assert RunResult().location is None
