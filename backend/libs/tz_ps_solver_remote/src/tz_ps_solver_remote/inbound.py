"""The inbound side of the remote seam.

When the remote service reports progress, its webhook / queue consumer
deserializes the event into ``(job_id, …)`` and calls one of these handlers. They
are thin adapters over the runner's ambient status handlers — the *same* handlers
the in-process solver uses — so the status-update logic is never duplicated per
transport. This module is where a real deployment would mount its HTTP route or
subscription; the functions take primitives so they compose with any transport.
"""

from __future__ import annotations

from tz_ps_runner import JobId, Outcome, mark_running, update_job_status


def handle_started(job_id: JobId) -> None:
    """Record that the remote service has started solving this job."""
    mark_running(job_id)


def handle_completion(job_id: JobId, outcome: Outcome) -> None:
    """Record the terminal outcome reported by the remote service. Idempotent."""
    update_job_status(job_id, outcome)
