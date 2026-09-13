"""ObjectKey refuses a key an object store cannot address, before any adapter sees it."""

from __future__ import annotations

import pytest
from pydantic import BaseModel
from tz_ps_models import HandoverNetworkLocation, ObjectKey


class _Addressed(BaseModel):
    """A str subclass needs __get_pydantic_core_schema__ or no model can hold one."""

    location: HandoverNetworkLocation


def _location() -> HandoverNetworkLocation:
    return HandoverNetworkLocation(
        network_document=ObjectKey("handover/job-7/1/network.json"),
        series_table=ObjectKey("handover/job-7/1/series.parquet"),
    )


def test_a_key_is_the_text_it_was_built_from() -> None:
    assert ObjectKey("handover/job-7/1/network.json") == "handover/job-7/1/network.json"


@pytest.mark.parametrize(
    "refused",
    [
        "",
        "/handover/network.json",
        "handover/network.json/",
        "handover\\network.json",
        "handover//network.json",
        "handover/./network.json",
        "handover/../network.json",
        "..",
    ],
)
def test_an_unusable_key_is_refused(refused: str) -> None:
    with pytest.raises(ValueError):
        ObjectKey(refused)


def test_a_model_reads_both_keys_back_as_keys() -> None:
    read_back = _Addressed.model_validate_json(_Addressed(location=_location()).model_dump_json())

    assert read_back.location == _location()
    assert isinstance(read_back.location.network_document, ObjectKey)
    assert isinstance(read_back.location.series_table, ObjectKey)


def test_a_model_refuses_an_unusable_key() -> None:
    with pytest.raises(ValueError):
        _Addressed.model_validate(
            {"location": {"network_document": "/absolute", "series_table": "a/b"}}
        )


def test_the_two_keys_are_written_as_plain_strings() -> None:
    written = _Addressed(location=_location()).model_dump(mode="json")

    assert written == {
        "location": {
            "network_document": "handover/job-7/1/network.json",
            "series_table": "handover/job-7/1/series.parquet",
        }
    }
