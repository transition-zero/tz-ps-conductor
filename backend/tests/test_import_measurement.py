"""The import measurement wrapper: what it records, and that it stays comparable.

The point of a baseline is that a later run can be read against it, so the machine,
the fixture and the repetition count are recorded next to the numbers. Without them a
duration says nothing.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from tests.import_measurement import measure_import


# What it records is the same whatever it is pointed at, so this runs against a network
# the suite writes rather than a download. A duration measured here is not a baseline:
# a baseline needs a real network, measured deliberately rather than in a test run.
@pytest.fixture(scope="module")
def measured(generated_network_file_at_scale: Path):  # type: ignore[no-untyped-def]
    return measure_import("pypsa", generated_network_file_at_scale, repetitions=2)


class TestTheStagesAreMeasuredSeparately:
    def test_the_read_stage_records_a_duration_and_a_peak(self, measured) -> None:  # type: ignore[no-untyped-def]
        assert measured.read.seconds > 0
        assert measured.read.peak_bytes > 0

    def test_the_translate_stage_records_its_own_duration_and_peak(self, measured) -> None:  # type: ignore[no-untyped-def]
        assert measured.translate.seconds > 0
        assert measured.translate.peak_bytes > 0

    def test_the_two_stages_are_measured_apart(self, measured) -> None:  # type: ignore[no-untyped-def]
        # Reported per stage rather than as one total, which is the whole reason for
        # measuring: a regression in one is invisible in the sum of both.
        assert measured.read.seconds != measured.translate.seconds
        assert measured.total_seconds == pytest.approx(
            measured.read.seconds + measured.translate.seconds
        )


class TestTheRunIsReproducible:
    def test_the_fixture_is_identified_by_digest(  # type: ignore[no-untyped-def]
        self, measured, generated_network_file_at_scale: Path
    ) -> None:
        # A name alone would not say which file: the digest is what makes two runs
        # comparable, and what catches a fixture swapped underneath a baseline.
        assert measured.fixture.name == generated_network_file_at_scale.name
        assert len(measured.fixture.sha256) == 64
        assert measured.fixture.size_bytes == generated_network_file_at_scale.stat().st_size

    def test_the_machine_is_recorded(self, measured) -> None:  # type: ignore[no-untyped-def]
        assert measured.machine.platform
        assert measured.machine.python_version
        assert measured.machine.cpu_count >= 1

    def test_the_repetition_count_is_recorded(self, measured) -> None:  # type: ignore[no-untyped-def]
        assert measured.repetitions == 2

    def test_it_reports_the_fastest_run(self, measured) -> None:  # type: ignore[no-untyped-def]
        # The fastest is the one least contaminated by whatever else the machine was
        # doing, so it is the figure that stays comparable between runs.
        assert measured.read.seconds == min(measured.read_samples)
        assert len(measured.read_samples) == measured.repetitions

    def test_it_describes_itself_for_the_record(  # type: ignore[no-untyped-def]
        self, measured, generated_network_file_at_scale: Path
    ) -> None:
        described = measured.describe()
        assert generated_network_file_at_scale.name in described
        assert "read" in described and "translate" in described


class TestItImportsWhatItMeasures:
    def test_the_measured_import_returns_the_same_network(self, measured) -> None:  # type: ignore[no-untyped-def]
        # A wrapper measuring something other than the real import would be worse than
        # no measurement, so it hands back what it built.
        assert measured.network.model.components


def test_repetitions_must_be_at_least_one(generated_network_file_at_scale: Path) -> None:
    with pytest.raises(ValueError, match="repetitions"):
        measure_import("pypsa", generated_network_file_at_scale, repetitions=0)


def test_the_peak_is_what_the_block_allocated_not_what_was_already_held() -> None:
    """tracemalloc's peak is an absolute high-water mark, not a delta, so a caller
    already holding memory would otherwise have all of it charged to the block - and
    both stages would report the same figure."""
    import tracemalloc

    from tests.import_measurement import _peak_bytes

    tracemalloc.start()
    try:
        held = [0] * 5_000_000  # ~40 MB alive before the measured block
        _, peak = _peak_bytes(lambda: [0] * 10)
        assert len(held) == 5_000_000  # keep it alive across the measurement
    finally:
        tracemalloc.stop()

    assert peak < 1_000_000
