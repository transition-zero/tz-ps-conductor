"""ObjectNotFoundError — what an adapter raises, and what survives a rebuild."""

from __future__ import annotations

import pickle

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectNotFoundError

KEY = ObjectKey("handover/job-7/1/series.parquet")


def test_the_message_names_the_key() -> None:
    assert str(ObjectNotFoundError(KEY)) == "no object at 'handover/job-7/1/series.parquet'"


def test_the_key_is_readable_on_the_error() -> None:
    assert ObjectNotFoundError(KEY).key == KEY


def test_it_rebuilds_from_its_args() -> None:
    rebuilt = pickle.loads(pickle.dumps(ObjectNotFoundError(KEY)))

    assert isinstance(rebuilt.key, ObjectKey)
    assert rebuilt.key == KEY


def test_it_refuses_a_key_that_is_not_one() -> None:
    with pytest.raises(ValueError):
        ObjectNotFoundError(ObjectKey("/absolute"))
