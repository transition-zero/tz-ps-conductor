"""Where one solve attempt puts its four objects, and what deletes them."""

from __future__ import annotations

import pytest
from pydantic import BaseModel, ConfigDict, ValidationError
from tz_ps_datawarehouse import RunStore
from tz_ps_datawarehouse.adapters.outbound._run_kinds import (
    serialize_run_input,
    serialize_run_target,
)
from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter
from tz_ps_models import (
    AmbiguousRunValuesKeyError,
    FailureReason,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    ObjectKey,
    Outcome,
)
from tz_ps_ports import ObjectStore
from tz_ps_runner import HandoverSpace, discard_orphan_handovers
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

HANDOVER = ObjectKey("handover")


@pytest.fixture
def object_store() -> ObjectStore:
    return InMemoryObjectStore()


@pytest.fixture
def space(object_store: ObjectStore, handover_writer: SolvedNetworkWriter) -> HandoverSpace:
    return HandoverSpace(object_store, handover_writer)


def _write(space: HandoverSpace, job_id: str, attempt: int) -> None:
    for handover in (
        space.build_input_handover(job_id, attempt),
        space.build_output_handover(job_id, attempt, holds_a_dimension=False),
    ):
        with handover.open_topology_for_write() as stream:
            stream.write(b"{}")
        with handover.open_series_for_write() as stream:
            stream.write(b"parquet")


class TestWhereTheObjectsSit:
    def test_the_input_holds_a_document_and_a_table_of_its_own(self, space: HandoverSpace) -> None:
        record = space.build_input_handover("job-7", 1).as_record()

        assert record == HandoverKeys(
            topology=ObjectKey("handover/job-7/1/input/topology.json"),
            series=ObjectKey("handover/job-7/1/input/series.parquet"),
        )

    def test_the_output_sits_under_its_own_segment_with_its_run_values(
        self, space: HandoverSpace
    ) -> None:
        record = space.build_output_handover("job-7", 1, holds_a_dimension=False).as_record()

        assert record == HandoverKeys(
            topology=ObjectKey("handover/job-7/1/output/topology.json"),
            series=ObjectKey("handover/job-7/1/output/series.parquet"),
            run_values=ObjectKey("handover/job-7/1/output/run_values.parquet"),
        )

    def test_two_attempts_of_one_job_do_not_share_a_key(self, space: HandoverSpace) -> None:
        assert (
            space.build_output_handover("job-7", 1, holds_a_dimension=False).as_record()
            != space.build_output_handover("job-7", 2, holds_a_dimension=False).as_record()
        )

    def test_the_same_attempt_answers_the_same_keys_twice(self, space: HandoverSpace) -> None:
        """A publish replays in a later process and must read what the solve wrote."""
        assert (
            space.build_output_handover("job-7", 1, holds_a_dimension=False).as_record()
            == space.build_output_handover("job-7", 1, holds_a_dimension=False).as_record()
        )


class TestDiscard:
    def test_it_removes_every_object_of_the_job(
        self, space: HandoverSpace, object_store: ObjectStore
    ) -> None:
        _write(space, "job-7", 1)

        space.discard_handovers("job-7")

        assert list(object_store.iterate_keys_under(HANDOVER)) == []

    def test_it_removes_every_attempt_of_the_job(
        self, space: HandoverSpace, object_store: ObjectStore
    ) -> None:
        _write(space, "job-7", 1)
        _write(space, "job-7", 2)

        space.discard_handovers("job-7")

        assert list(object_store.iterate_keys_under(HANDOVER)) == []

    def test_it_leaves_another_job_alone(self, space: HandoverSpace) -> None:
        _write(space, "job-7", 1)
        _write(space, "job-8", 1)

        space.discard_handovers("job-7")

        assert space.list_job_ids() == ["job-8"]

    def test_a_job_that_wrote_nothing_is_not_a_fault(self, space: HandoverSpace) -> None:
        space.discard_handovers("job-7")  # must not raise

    def test_a_job_id_that_prefixes_another_leaves_it_alone(self, space: HandoverSpace) -> None:
        """iterate_keys_under matches a whole segment: job-21 is not under job-2."""
        _write(space, "job-2", 1)
        _write(space, "job-21", 1)

        space.discard_handovers("job-2")

        assert space.list_job_ids() == ["job-21"]


class TestDiscardOrphanHandovers:
    def test_a_handover_whose_job_is_gone_is_discarded(
        self, space: HandoverSpace, run_store: RunStore
    ) -> None:
        _write(space, "job-7", 1)

        discard_orphan_handovers(space, run_store)

        assert space.list_job_ids() == []

    @pytest.mark.parametrize(
        "outcome",
        [
            Outcome.build_success(),
            Outcome.build_failure(FailureReason.INFEASIBLE),
            Outcome.build_cancelled(),
        ],
    )
    def test_a_handover_whose_job_ended_is_discarded(
        self, space: HandoverSpace, run_store: RunStore, outcome: Outcome
    ) -> None:
        job_id = run_store.create_job("run-1")
        run_store.record_outcome(job_id, outcome)
        _write(space, job_id, 1)

        discard_orphan_handovers(space, run_store)

        assert space.list_job_ids() == []

    def test_a_handover_whose_job_is_live_is_kept(
        self, space: HandoverSpace, run_store: RunStore
    ) -> None:
        job_id = run_store.create_job("run-1")
        _write(space, job_id, 1)

        discard_orphan_handovers(space, run_store)

        assert space.list_job_ids() == [job_id]


class TestJobIds:
    def test_an_empty_store_holds_no_job(self, space: HandoverSpace) -> None:
        assert space.list_job_ids() == []

    def test_each_job_is_named_once(self, space: HandoverSpace) -> None:
        _write(space, "job-7", 1)
        _write(space, "job-7", 2)

        assert space.list_job_ids() == ["job-7"]

    def test_they_come_back_sorted(self, space: HandoverSpace) -> None:
        _write(space, "job-8", 1)
        _write(space, "job-7", 1)

        assert space.list_job_ids() == ["job-7", "job-8"]


def test_an_object_at_the_prefix_itself_names_no_job(handover_writer: SolvedNetworkWriter) -> None:
    # iterate_keys_under answers a key at the prefix as well as under it, so a split
    # would read past the end of a one-segment key.
    store = InMemoryObjectStore()
    space = HandoverSpace(store, handover_writer)
    with store.open_for_write(ObjectKey("handover")) as stream:
        stream.write(b"not a job's object")

    assert space.list_job_ids() == []


class _ReleasedHandoverKeys(BaseModel):
    """``HandoverKeys`` as an app released before run values by label holds it."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    topology: ObjectKey
    series: ObjectKey
    run_values: ObjectKey | None = None


def _read_as_released(record: HandoverKeys) -> _ReleasedHandoverKeys:
    return _ReleasedHandoverKeys.model_validate(record.model_dump())


class TestTheRunValuesOfANetworkThatHoldsADimension:
    @pytest.mark.parametrize("built", ["build_output_handover", "build_measures_handover"])
    def test_an_app_released_before_them_refuses_the_handover(
        self, space: HandoverSpace, built: str
    ) -> None:
        arguments = ("job-7", 1) if built == "build_output_handover" else ("work-7",)

        handover = getattr(space, built)(*arguments, holds_a_dimension=True)

        record = handover.as_record()
        assert handover.run_values is not None
        assert record.run_values is None
        assert record.run_values_by_label is not None
        with pytest.raises(ValidationError, match="run_values_by_label"):
            _read_as_released(record)

    @pytest.mark.parametrize("built", ["build_output_handover", "build_measures_handover"])
    def test_a_network_with_no_dimension_keeps_them_under_the_key_it_had(
        self, space: HandoverSpace, built: str
    ) -> None:
        arguments = ("job-7", 1) if built == "build_output_handover" else ("work-7",)

        record = getattr(space, built)(*arguments, holds_a_dimension=False).as_record()

        assert record.run_values_by_label is None
        assert record.run_values == ObjectKey(
            f"{record.topology.rsplit('/', 1)[0]}/run_values.parquet"
        )

    @pytest.mark.parametrize("kind", ["input", "target"])
    def test_the_stored_run_of_a_network_with_no_dimension_holds_the_key_it_had(
        self, kind: str
    ) -> None:
        keys = HandoverKeys(
            topology=ObjectKey("t.json"),
            series=ObjectKey("s.parquet"),
            run_values=ObjectKey("r.parquet"),
        )

        row = (
            serialize_run_input(HandoverInput(framework="pypsa", keys=keys))
            if kind == "input"
            else serialize_run_target(HandoverTarget(keys=keys))
        )

        assert row[f"{kind}_run_values_key"] == "r.parquet"

    def test_a_handover_recorded_before_the_key_reads_as_holding_none_by_label(self) -> None:
        recorded = {"topology": "t.json", "series": "s.parquet", "run_values": "r.parquet"}

        keys = HandoverKeys.model_validate(recorded)

        assert keys.run_values == "r.parquet"
        assert keys.run_values_by_label is None

    def test_a_handover_names_its_run_values_under_one_key(self) -> None:
        with pytest.raises(ValidationError) as refused:
            HandoverKeys(
                topology=ObjectKey("t.json"),
                series=ObjectKey("s.parquet"),
                run_values=ObjectKey("r.parquet"),
                run_values_by_label=ObjectKey("l.parquet"),
            )

        (error,) = refused.value.errors()
        assert isinstance(error["ctx"]["error"], AmbiguousRunValuesKeyError)

    @pytest.mark.parametrize("kind", ["input", "target"])
    def test_the_stored_run_holds_no_run_values_key_for_that_app_to_read(self, kind: str) -> None:
        keys = HandoverKeys(
            topology=ObjectKey("t.json"),
            series=ObjectKey("s.parquet"),
            run_values_by_label=ObjectKey("l.parquet"),
        )

        row = (
            serialize_run_input(HandoverInput(framework="pypsa", keys=keys))
            if kind == "input"
            else serialize_run_target(HandoverTarget(keys=keys))
        )

        assert row[f"{kind}_run_values_key"] is None
        assert "l.parquet" not in row.values()
