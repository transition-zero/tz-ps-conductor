"""The pull request gate of #3135 and #3136: every supported atom and combination type
has a case, and every case is one the suite and the benchmark can send."""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping
from dataclasses import fields

import pytest
from tz_ps_models import Aggregate, Framework, OverTime
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.expression_cases import (
    MEASURE_COMPONENT_TYPES,
    RUN_LEVEL_ROW,
    SMALL_INPUTS_EMISSIONS,
    SMALL_INPUTS_GENERATORS,
    SMALL_SOLVED_GENERATORS,
)
from tz_ps_testing.expression_catalogue import (
    EXCLUDED_ENTRIES,
    Fixture,
    Request,
    build_inventory,
    build_required_entries,
    build_stale_exclusions,
    build_uncovered_entries,
    list_cases,
    list_correctness_cases,
)


@pytest.fixture
def framework() -> Framework:
    """PyPSA, because both fixtures are PyPSA networks. An atom only another framework
    declares therefore needs no case, and this gate says nothing about it."""
    return PyPSAFramework()


def _build_report(missing: frozenset[object]) -> str:
    return ", ".join(sorted(str(entry) for entry in missing))


def test_every_supported_atom_has_a_correctness_case(framework: Framework) -> None:
    required = build_required_entries(framework, measures_apart=False)

    missing = build_uncovered_entries(list_correctness_cases(), required)

    assert not missing, (
        "these atoms or combination types have no correctness case in "
        f"tz_ps_testing.expression_cases: {_build_report(missing)}"
    )


def test_every_supported_atom_has_a_benchmark_case(framework: Framework) -> None:
    required = build_required_entries(framework, measures_apart=True)

    missing = build_uncovered_entries(list_cases(), required)

    assert not missing, (
        "these atoms or combination types have no benchmark case in "
        f"tz_ps_testing.expression_cases: {_build_report(missing)}"
    )


def test_each_measure_case_reads_a_component_type_its_measure_accepts(
    framework: Framework,
) -> None:
    """A measure refuses a type it does not declare at the shape check, so a case naming
    the wrong one times that refusal and never reads a measure."""
    accepted = {measure.name: measure.component_types for measure in framework.measures}

    wrong = {
        name: component_type
        for name, component_type in MEASURE_COMPONENT_TYPES.items()
        if (held := accepted[name]) is not None and component_type not in held
    }

    assert wrong == {}, f"each measure accepts {accepted}"


def test_every_measure_has_a_benchmark_case(framework: Framework) -> None:
    named = {name for name in MEASURE_COMPONENT_TYPES} | {"supply"}

    assert named == {measure.name for measure in framework.measures}


def test_every_case_request_builds_a_value_query() -> None:
    """The benchmark sends each case in process rather than over HTTP, so a case whose
    request `ValueQuery` refuses fails here rather than in the nightly."""
    for case in list_cases():
        query = case.request.build_query(case.expression)

        assert query.expression == case.expression, case.case_id
        assert query.aggregate is case.request.aggregate, case.case_id
        assert query.over_time is case.request.over_time, case.case_id
        assert query.group_by == case.request.group_by, case.case_id


ANOTHER_REQUEST: Mapping[str, Request] = {
    "group_by": Request(group_by=("carrier",)),
    "aggregate": Request(aggregate=Aggregate.MEAN),
    "over_time": Request(over_time=OverTime.SUM),
    "offset": Request(offset=3),
    "limit": Request(limit=5),
    "bucket_starts": Request(bucket_starts=(0, 4)),
}
"""One request for each field, each differing from the plain request in that field alone."""


def test_a_request_that_differs_in_one_field_builds_another_workload_key() -> None:
    """The benchmark reads a case id as the name of a workload, and compares tonight's
    reading of a case with the last reading of the same workload. A key that leaves a field
    out would compare a reading of one request with a reading of another."""
    # Arrange
    plain = Request()
    assert set(ANOTHER_REQUEST) == {held.name for held in fields(Request)}

    # Act
    keys = {request.build_workload_key() for request in ANOTHER_REQUEST.values()}

    # Assert
    assert len(keys) == len(ANOTHER_REQUEST)
    assert plain.build_workload_key() not in keys


def test_each_exclusion_names_an_atom_the_language_still_holds(framework: Framework) -> None:
    """An exclusion for an atom the language dropped would hide, so it fails instead."""
    stale = build_stale_exclusions(framework)

    assert not stale, (
        f"EXCLUDED_ENTRIES names {sorted(stale)}, which the expression language no longer "
        "holds; remove the entry"
    )


def test_every_exclusion_gives_a_reason() -> None:
    assert all(reason.strip() for reason in EXCLUDED_ENTRIES.values())


def test_each_case_id_is_used_once() -> None:
    repeated = [
        case_id
        for case_id, count in Counter(case.case_id for case in list_cases()).items()
        if count > 1
    ]

    assert not repeated, f"a stored timing is keyed by the case id, so {repeated} must differ"


def test_each_case_covers_an_entry_the_inventory_holds(framework: Framework) -> None:
    held = build_inventory(framework, measures_apart=True) | build_inventory(
        framework, measures_apart=False
    )

    unknown = {entry for case in list_cases() for entry in case.covers} - held

    assert not unknown, (
        f"these cases name entries the inventory does not hold: {_build_report(frozenset(unknown))}"
    )


def test_a_reference_names_only_components_its_fixture_declares() -> None:
    """A reference that names a component its fixture does not hold answers a number for a
    row the query never returns, and the case would still pass on a wrong filter."""
    run_level = set(RUN_LEVEL_ROW)
    declared = {
        Fixture.SMALL_INPUTS: {held.name for held in SMALL_INPUTS_GENERATORS} | run_level,
        Fixture.SMALL_SOLVED: {held.name for held in SMALL_SOLVED_GENERATORS} | run_level,
    }
    for case in list_correctness_cases():
        assert case.reference is not None
        assert case.reference.components, case.case_id

        unknown = set(case.reference.components) - declared[case.fixture]

        assert not unknown, f"{case.case_id} names {sorted(unknown)}"


def test_each_generator_declares_three_different_static_numbers() -> None:
    """A fixture that writes one number into ``capital_cost``, ``marginal_cost`` and
    ``p_nom`` answers the same number for all three, so a read of the wrong attribute
    passes every cost case."""
    for held in SMALL_INPUTS_GENERATORS:
        numbers = (held.capital_cost, held.marginal_cost, held.p_nom)

        assert len(set(numbers)) == len(numbers), f"{held.name} declares {numbers}"


def test_each_carrier_declares_its_own_emissions() -> None:
    """The case that follows a generator's reference to its carrier reads one row of this
    table, so two carriers holding one number cannot be told apart."""
    assert len(set(SMALL_INPUTS_EMISSIONS.values())) == len(SMALL_INPUTS_EMISSIONS)
