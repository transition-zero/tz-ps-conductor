"""A run is one solve that produced one set of results; a job is one attempt to
execute it."""

from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import datetime
from typing import NamedTuple, cast

from pydantic import BaseModel, ConfigDict, JsonValue

from tz_ps_models.component import _EXTENDED_FLOAT_SENTINELS
from tz_ps_models.errors import UnpinnedNetworkError
from tz_ps_models.job import Job
from tz_ps_models.run_result import OBJECTIVE, SOLVE_TIME
from tz_ps_models.types import ExtendedFloat, StorableText
from tz_ps_models.values import MetadataValue, normalise_extended_float
from tz_ps_models.version import VersionId


class NetworkRef(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText
    name: StorableText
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
    # attempts all failed keeps None. When an attempt ended, whatever its outcome, is
    # the attempt's own ``finished_at``.
    finished_at: datetime | None = None
    # The version this run wrote its results onto. Held here as well as on that
    # version, so naming it costs no scan of the network's history. None until the
    # run reaches a terminal outcome, and for a solve of a model never saved.
    output_version_id: VersionId | None = None
    objective: ExtendedFloat | None = None
    solve_seconds: float | None = None


class RunMeasurements(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    objective: ExtendedFloat | None = None
    solve_seconds: float | None = None

    @classmethod
    def build_from_metadata(cls, metadata: Mapping[str, MetadataValue]) -> RunMeasurements:
        return cls(
            objective=_as_objective(metadata.get(OBJECTIVE)),
            solve_seconds=_as_seconds(metadata.get(SOLVE_TIME)),
        )


def _as_objective(value: MetadataValue | None) -> ExtendedFloat | None:
    if value is None or isinstance(value, bool):
        return None
    normalised = normalise_extended_float(value)
    if isinstance(normalised, str):
        return cast(ExtendedFloat, normalised) if normalised in _EXTENDED_FLOAT_SENTINELS else None
    return float(normalised)


def _as_seconds(value: MetadataValue | None) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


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
