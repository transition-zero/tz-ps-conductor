"""JobHandle — the caller's view of a submitted solve.

Holds a job id plus the stores needed to read back. status/outcome come from the
JobStore; result() resolves the ResultRef through the ResultStore. The same
handle behaves identically whether the job finished inline (v1) or hours later.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_runner.domain.errors import UnknownJobError
from tz_ps_runner.domain.types import Job, JobId, JobStatus, Outcome
from tz_ps_runner.ports.outbound.job_store import JobStore
from tz_ps_runner.ports.outbound.result_store import ResultStore


@dataclass(frozen=True)
class JobHandle:
    job_id: JobId
    jobs: JobStore
    results: ResultStore

    def status(self) -> JobStatus:
        return self._job().status

    def outcome(self) -> Outcome | None:
        return self._job().outcome

    def result(self) -> object:
        """The solved results, resolved through the ResultStore.

        Raises ValueError unless the job has succeeded.
        """
        outcome = self.outcome()
        if outcome is None or not outcome.is_success or outcome.result_ref is None:
            raise ValueError(f"job {self.job_id!r} has no results (status {self.status().value})")
        return self.results.get(outcome.result_ref)

    def _job(self) -> Job:
        job = self.jobs.get(self.job_id)
        if job is None:
            raise UnknownJobError(self.job_id)
        return job
