"""The inbound side of the remote seam.

Thin adapters a webhook / queue consumer calls when the remote service reports
back; they delegate to the ambient runner's status handlers, so the logic is not
duplicated per transport.
"""

from __future__ import annotations

from tz_ps_runner import JobId, Outcome, runner


def handle_started(job_id: JobId) -> None:
    """Record that the remote service has started solving this job."""
    runner.mark_running(job_id)


def handle_completion(job_id: JobId, outcome: Outcome) -> None:
    """Record the terminal outcome reported by the remote service. Idempotent."""
    runner.update_job_status(job_id, outcome)
