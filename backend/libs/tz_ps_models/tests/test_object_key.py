"""ObjectKey refuses a key an object store cannot address, before any adapter sees it."""

from __future__ import annotations

import pytest
from pydantic import BaseModel, ValidationError
from tz_ps_models import ObjectKey
from tz_ps_models.errors import InvalidObjectKeyError


class _Addressed(BaseModel):
    """A str subclass needs __get_pydantic_core_schema__ or no model can hold one."""

    key: ObjectKey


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
        "C:/handover/network.json",
        "C:handover/network.json",
    ],
)
def test_an_unusable_key_is_refused(refused: str) -> None:
    with pytest.raises(InvalidObjectKeyError):
        ObjectKey(refused)


def test_a_model_reads_a_key_back_as_a_key() -> None:
    read_back = _Addressed.model_validate_json(
        _Addressed(key=ObjectKey("handover/job-7/1/series.parquet")).model_dump_json()
    )

    assert isinstance(read_back.key, ObjectKey)
    assert read_back.key == "handover/job-7/1/series.parquet"


def test_a_model_refuses_an_unusable_key() -> None:
    with pytest.raises(ValueError):
        _Addressed.model_validate({"key": "/absolute"})


def test_a_key_is_written_as_a_plain_string() -> None:
    written = _Addressed(key=ObjectKey("handover/network.json")).model_dump(mode="json")

    assert written == {"key": "handover/network.json"}


def test_a_model_refuses_bytes_where_a_key_belongs() -> None:
    # Direct construction cannot accept bytes, so deserialization must not either.
    with pytest.raises(ValidationError):
        _Addressed.model_validate({"key": b"handover/network.json"})
