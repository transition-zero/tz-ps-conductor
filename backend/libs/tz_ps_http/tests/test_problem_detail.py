from __future__ import annotations

from tz_ps_http.app import _detail_of
from tz_ps_http.schemas import ComponentCreate

from tz_ps_composer import ProjectMismatchError, ProjectNotFoundError


def test_a_key_error_is_not_quoted_twice() -> None:
    assert _detail_of(ProjectNotFoundError("ghost")) == "no project 'ghost'"


def test_a_value_error_reads_as_written() -> None:
    assert _detail_of(ProjectMismatchError("network belongs to 'acme'")) == (
        "network belongs to 'acme'"
    )


def test_an_ambiguous_component_type_is_reported_rather_than_swallowed() -> None:
    """The guard exists to make a misconfiguration legible, so reporting it as the
    generic internal error would defeat it: the operator would see a crash rather than
    the two frameworks that disagree."""
    from tz_ps_http.app import _PROBLEM_BY_ERROR
    from tz_ps_http.errors import AmbiguousComponentTypeError

    problem = _PROBLEM_BY_ERROR[AmbiguousComponentTypeError]

    # 500, because the deployment is misconfigured and nothing the client sent is wrong.
    assert problem.status == 500
    assert problem.slug == "ambiguous-component-type"


def test_an_ordinary_attribute_is_still_accepted() -> None:
    created = ComponentCreate.model_validate(
        {"name": "b1", "component_type": "Bus", "v_nom": 380.0}
    )

    assert created.attributes() == {"v_nom": 380.0}


def test_an_unreadable_stored_record_names_the_record_rather_than_crashing() -> None:
    """A stored network the current model refuses is a condition an operator must act
    on, and the client should learn which network is unreadable. Left unmapped it
    answers the generic internal error, which names nothing at all."""
    from tz_ps_datawarehouse import CorruptRecordError
    from tz_ps_http.app import _PROBLEM_BY_ERROR

    problem = _PROBLEM_BY_ERROR[CorruptRecordError]

    # 500: the stored data is wrong, and nothing the client sent is.
    assert problem.status == 500
    assert problem.slug == "stored-network-unreadable"
    assert "acme/baseline" in problem.detail(
        CorruptRecordError("acme/baseline", identity="acme/baseline")
    )


def test_an_unreadable_record_does_not_publish_a_filesystem_path() -> None:
    """The detail reaches the client, so it must name the record, not the storage.

    A file-backed adapter names the path it could not read, which is server layout.
    Mapping the error must not start publishing that.
    """
    from pathlib import Path

    from tz_ps_datawarehouse import CorruptRecordError
    from tz_ps_http.app import _PROBLEM_BY_ERROR

    problem = _PROBLEM_BY_ERROR[CorruptRecordError]
    from_a_file = problem.detail(
        CorruptRecordError(Path("/srv/tzps/data/networks/YWNtZQ==/YmFzZWxpbmU=.json"))
    )

    assert "/srv/tzps" not in from_a_file
    assert "YWNtZQ==" not in from_a_file

    # An adapter that knows the record's identity may name it: that is not layout.
    named = problem.detail(CorruptRecordError("acme/baseline", identity="acme/baseline"))
    assert "acme/baseline" in named
