from __future__ import annotations


def test_an_unreadable_stored_record_names_the_record_rather_than_crashing() -> None:
    """A stored network the current model refuses is a condition an operator must act
    on, and the client should learn which network is unreadable. Left unmapped it
    answers the generic internal error, which names nothing at all."""
    from tz_ps_datawarehouse import CorruptRecordError
    from tz_ps_http.problems import PROBLEM_BY_ERROR

    problem = PROBLEM_BY_ERROR[CorruptRecordError]

    # 500: the stored data is wrong, and nothing the client sent is.
    assert problem.status == 500
    assert problem.slug == "stored-network-unreadable"
    assert "acme/baseline" in problem.detail(CorruptRecordError("acme/baseline"))


def test_an_unreadable_record_does_not_publish_a_filesystem_path() -> None:
    """The detail reaches the client, so it must name the record, not the storage.

    A file-backed adapter names the path it could not read, which is server layout.
    Mapping the error must not start publishing that.
    """
    from pathlib import Path

    from tz_ps_datawarehouse import CorruptRecordError
    from tz_ps_http.problems import PROBLEM_BY_ERROR

    problem = PROBLEM_BY_ERROR[CorruptRecordError]
    from_a_file = problem.detail(
        CorruptRecordError(Path("/srv/tzps/data/networks/YWNtZQ==/YmFzZWxpbmU=.json"))
    )

    assert "/srv/tzps" not in from_a_file
    assert "YWNtZQ==" not in from_a_file

    # An adapter that knows the record's identity may name it: that is not layout.
    named = problem.detail(CorruptRecordError("acme/baseline"))
    assert "acme/baseline" in named
