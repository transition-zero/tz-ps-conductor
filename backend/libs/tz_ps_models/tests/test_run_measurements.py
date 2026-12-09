from __future__ import annotations

import pytest
from tz_ps_models import (
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    SOLVE_TIME,
    ExtendedFloat,
    JobStatus,
    RunMeasurements,
    build_run_facts,
)
from tz_ps_models.values import MetadataValue


@pytest.mark.parametrize(
    ("objective", "expected"),
    [
        (1500.0, 1500.0),
        (1500, 1500.0),
        ("Infinity", "Infinity"),
        ("-Infinity", "-Infinity"),
        ("NaN", "NaN"),
        (float("nan"), "NaN"),
        ("1500", None),
        ("inf", "Infinity"),
        (True, None),
        (None, None),
    ],
)
def test_an_objective_is_kept_as_a_number_or_its_sentinel(
    objective: MetadataValue, expected: float | str | None
) -> None:
    # Act
    measurements = RunMeasurements.build_from_metadata({OBJECTIVE: objective})

    # Assert
    assert measurements.objective == expected


@pytest.mark.parametrize(
    ("objective", "constant", "expected"),
    [
        (65_532.28, 200.0, 65_732.28),
        (65_732.28, 0.0, 65_732.28),
        (1500.0, None, 1500.0),
        (1500.0, "200", 1500.0),
        (1500.0, float("nan"), 1500.0),
        ("Infinity", 200.0, "Infinity"),
        (None, 200.0, None),
    ],
)
def test_the_objective_is_the_stored_one_plus_the_fixed_part_held_apart(
    objective: MetadataValue, constant: MetadataValue | None, expected: float | str | None
) -> None:
    """A solve reports the capital cost of capacity that already exists apart from the
    objective, and a run answers the whole cost."""
    # Arrange
    metadata = {OBJECTIVE: objective} if objective is not None else {}
    if constant is not None:
        metadata[OBJECTIVE_CONSTANT] = constant

    # Act
    measurements = RunMeasurements.build_from_metadata(metadata)

    # Assert
    assert measurements.objective == pytest.approx(expected)


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [
        (2.5, 2.5),
        (3, 3.0),
        (float("nan"), None),
        (float("inf"), None),
        ("2.5", None),
        (True, None),
        (None, None),
    ],
)
def test_a_solve_time_is_kept_only_as_a_finite_number(
    seconds: MetadataValue, expected: float | None
) -> None:
    # Act
    measurements = RunMeasurements.build_from_metadata({SOLVE_TIME: seconds})

    # Assert
    assert measurements.solve_seconds == expected


@pytest.mark.parametrize(
    "objective", ["Infinity", "-Infinity", "NaN", float("inf"), float("nan"), None]
)
def test_an_objective_no_number_can_hold_is_a_fact_with_no_value(
    objective: ExtendedFloat | None,
) -> None:
    # Act
    facts = build_run_facts(JobStatus.SUCCEEDED, objective, 1.5)

    # Assert
    assert [(fact.name, fact.value) for fact in facts] == [
        ("objective", None),
        ("solve_seconds", 1.5),
    ]


@pytest.mark.parametrize(
    "status", [JobStatus.SUBMITTED, JobStatus.RUNNING, JobStatus.FAILED, JobStatus.CANCELLED]
)
def test_a_run_whose_attempt_has_not_succeeded_lists_no_fact(status: JobStatus) -> None:
    assert build_run_facts(status, 1500.0, 1.5) == ()
