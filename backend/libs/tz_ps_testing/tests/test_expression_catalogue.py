"""The pull request gate of #3135 and #3136: every supported atom and combination type
has a case, and every correctness formula is also timed."""

from __future__ import annotations

from collections import Counter

import pytest
from tz_ps_models import Framework
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.expression_catalogue import (
    EXCLUDED_ENTRIES,
    find_unexcluded_names,
    list_cases,
    list_correctness_cases,
    list_inventory,
    list_required_entries,
    list_uncovered_entries,
)


@pytest.fixture
def framework() -> Framework:
    return PyPSAFramework()


def _build_report(missing: frozenset[object]) -> str:
    return ", ".join(sorted(str(entry) for entry in missing))


def test_every_supported_atom_has_a_correctness_case(framework: Framework) -> None:
    required = list_required_entries(framework, measures_apart=False)

    missing = list_uncovered_entries(list_correctness_cases(), required)

    assert not missing, (
        "these atoms or combination types have no correctness case in "
        f"tz_ps_testing.expression_cases: {_build_report(missing)}"
    )


def test_every_supported_atom_has_a_benchmark_case(framework: Framework) -> None:
    required = list_required_entries(framework, measures_apart=True)

    missing = list_uncovered_entries(list_cases(), required)

    assert not missing, (
        "these atoms or combination types have no benchmark case in "
        f"tz_ps_testing.expression_cases: {_build_report(missing)}"
    )


def test_every_correctness_formula_is_also_a_benchmark_case() -> None:
    timed = {case.expression for case in list_cases()}

    missing = {case.expression for case in list_correctness_cases()} - timed

    assert not missing, f"these formulas are checked but never timed: {sorted(missing)}"


def test_each_exclusion_names_an_atom_the_language_still_holds(framework: Framework) -> None:
    """An exclusion for an atom the language dropped would hide, so it fails instead."""
    stale = find_unexcluded_names(framework)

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
    held = list_inventory(framework, measures_apart=True) | list_inventory(
        framework, measures_apart=False
    )

    unknown = {entry for case in list_cases() for entry in case.covers} - held

    assert not unknown, (
        f"these cases name entries the inventory does not hold: {_build_report(frozenset(unknown))}"
    )


def test_a_reference_reads_only_the_components_its_case_names() -> None:
    """A reference that reads a component the formula leaves out would answer the wrong
    number for every filter case."""
    for case in list_correctness_cases():
        assert case.reference is not None
        assert case.reference.components, case.case_id
