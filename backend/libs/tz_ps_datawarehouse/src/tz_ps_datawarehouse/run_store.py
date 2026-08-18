"""The RunStore outbound (driven) port: the record of a solve, which its jobs are
attempts to execute.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import NamedTuple, Protocol

from pydantic import BaseModel, ConfigDict, JsonValue
from tz_ps_models import JobId, NetworkRef, Run, RunCreateResult, RunId


class RunRequest(BaseModel):
    """What a solve was asked to do, and what a replayed idempotency key is compared
    against."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    network: NetworkRef | None = None
    solve_params: Mapping[str, JsonValue] = {}


class RunSubmission(NamedTuple):
    """A claimed run and the initial job created in the same durable operation."""

    run_id: RunId
    job_id: JobId
    is_new: bool


class RunStore(Protocol):
    def submit(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunSubmission:
        """Claim a run and create its initial job atomically.

        A replay returns the original run and job with ``is_new`` false.  The caller may
        dispatch only a new submission, so a crashed submission is never left as a run
        that no executor can discover.
        """
        ...

    def create(self, request: RunRequest, *, idempotency_key: str | None = None) -> RunCreateResult:
        """Record a solve and report the disposition.

        Raises UnpinnedNetworkError if ``request.network`` names no ``version_id``: a
        run's results answer for one stored version, and which one cannot be worked out
        after the fact.

        ``idempotency_key`` lets a client retry a submission it never got an answer for
        without solving twice. An implementer must guarantee:

        - key None — always a fresh run, ``is_new`` True, and nothing recorded against
          any key.
        - key "" — raises EmptyIdempotencyKeyError. That is what an unset or defaulted
          config value looks like, and claiming it would collapse unrelated submissions
          onto one run. A caller wanting no deduplication passes None.
        - key unseen — a fresh run, ``is_new`` True, with the key recorded *in the same
          atomic step* as the run. Two concurrent claims on one key must not both create.
        - key seen, same ``request`` — the existing run id, ``is_new`` False.
        - key seen, different ``request`` — raises IdempotencyConflictError. Returning
          the original run would silently answer for something other than what was asked
          for.
        """
        ...

    def get(self, run_id: RunId) -> Run:
        """Load a run by id. Raises UnknownRunError if absent."""
        ...

    def exists(self, run_id: RunId) -> bool: ...

    def finish(self, run_id: RunId) -> None:
        """Stamp the run as having produced its results.

        Called once the results are readable and never before, so ``finished_at`` being
        set is what says a run has results. Raises UnknownRunError if absent.
        """
        ...

    # Anything annotated `list[...]` must sit above `def list`, here and in every
    # implementer: after it, `list` in an annotation resolves to the method.
    def list(self, network: NetworkRef | None = None) -> list[Run]:
        """Runs, most recent first, optionally only those for one stored network."""
        ...
