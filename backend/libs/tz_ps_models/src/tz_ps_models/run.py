"""A run is one solve that produced one set of results; a job is one attempt to
execute it."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import NamedTuple

from pydantic import BaseModel, ConfigDict, JsonValue

from tz_ps_models.errors import UnpinnedNetworkError
from tz_ps_models.job import Job
from tz_ps_models.version import VersionId


class NetworkRef(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    name: str
    version_id: VersionId | None = None


def validate_a_pinned_version(network: NetworkRef | None) -> NetworkRef | None:
    """``version_id`` is optional on NetworkRef, so a solve against "latest" would record
    no version and its results could never be tied back to the input they answer for."""
    if network is not None and network.version_id is None:
        raise UnpinnedNetworkError(f"network {network.name!r} is named at no version")
    return network


class Run(BaseModel):
    """``network`` is None for a solve of a model that was never saved."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: str
    network: NetworkRef | None = None
    solve_params: Mapping[str, JsonValue] = {}
    created_at: datetime
    # Only a success stamps this, so it means the results are readable; a run whose
    # attempts all failed keeps None and reports through the latest attempt's status.
    finished_at: datetime | None = None
    # The version this run wrote its results onto. Held here as well as on that
    # version, so naming it costs no scan of the network's history. None until the
    # run reaches a terminal outcome, and for a solve of a model never saved.
    output_version_id: VersionId | None = None


class RunView(BaseModel):
    """A run with the attempt whose status is the run's."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    run: Run
    latest_attempt: Job


class RunAttempt(NamedTuple):
    """Which attempt at which run authored a version.

    Keyed on the attempt, not the run: a retry is a second attempt at the same run,
    and it must be able to author the version its predecessor failed to.

    Field order is ``(run_id, attempt_id)`` — the reverse of ``Job(job_id, run_id)``.
    Construct with keywords; a swap type-checks.
    """

    run_id: str
    attempt_id: str
