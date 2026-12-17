"""A run is one solve that produced one set of results; a job is one attempt to
execute it."""

from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, Literal, NamedTuple, Self, cast

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from tz_ps_models.errors import AmbiguousRunValuesKeyError, UnpinnedNetworkError
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING
from tz_ps_models.job import Job
from tz_ps_models.object_key import ObjectKey
from tz_ps_models.run_result import OBJECTIVE, SOLVE_TIME
from tz_ps_models.run_warning import RunWarning
from tz_ps_models.types import ExtendedFloat, StorableText
from tz_ps_models.values import MetadataValue, normalise_extended_float
from tz_ps_models.version import VersionId


class NetworkRef(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText
    name: StorableText
    version_id: VersionId | None = None


class HandoverKeys(BaseModel):
    """The recorded form of a handover. A durable step's return value is written into a
    database and read back in a later process, so this holds keys and never a live store."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    topology: ObjectKey
    series: ObjectKey
    run_values: ObjectKey | None = None
    run_values_by_label: ObjectKey | None = None
    """In place of ``run_values`` for a network that holds a dimension, whose run values
    hold a set of rows for each label. An app released before the ``coordinates`` column
    reads ``run_values`` alone and adds every row, so it must find none here."""

    @model_validator(mode="after")
    def _validate_one_run_values_key(self) -> Self:
        if self.run_values is not None and self.run_values_by_label is not None:
            raise AmbiguousRunValuesKeyError(
                "a handover names its run values under one key, not both"
            )
        return self


class StoredVersionInput(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["stored-version"] = "stored-version"
    network: NetworkRef


class HandoverInput(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["handover"] = "handover"
    framework: str
    keys: HandoverKeys


RunInput = Annotated[StoredVersionInput | HandoverInput, Field(discriminator="kind")]


class NewVersionTarget(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["new-version"] = "new-version"


class HandoverTarget(BaseModel):
    """A run replaces the network at ``keys``, with the solve's run values where ``keys``
    names them, and a write that fails discards every object, also when ``keys`` held a
    network before."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["handover"] = "handover"
    keys: HandoverKeys


RunTarget = Annotated[NewVersionTarget | HandoverTarget, Field(discriminator="kind")]


def validate_a_pinned_version(input: RunInput) -> None:
    """``version_id`` is optional on NetworkRef, so a solve against "latest" would record
    no version and its results could never be tied back to the input they answer for."""
    if isinstance(input, StoredVersionInput) and input.network.version_id is None:
        raise UnpinnedNetworkError(f"network {input.network.name!r} is named at no version")


class Run(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: str
    input: RunInput
    target: RunTarget
    solve_params: Mapping[str, JsonValue] = {}
    method: str
    created_at: datetime
    # Only a success stamps this, so it means the results are readable; a run whose
    # attempts all failed keeps None. When an attempt ended, whatever its outcome, is
    # the attempt's own ``finished_at``.
    finished_at: datetime | None = None
    # The version this run wrote its results onto. Held here as well as on that
    # version, so naming it costs no scan of the network's history. None until the
    # run reaches a terminal outcome, and for a run with no ``NewVersionTarget``.
    output_version_id: VersionId | None = None
    objective: ExtendedFloat | None = None
    solve_seconds: float | None = None
    # A success's outcome's warnings, kept as its measurements are.
    warnings: tuple[RunWarning, ...] = ()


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
        return cast(ExtendedFloat, normalised) if normalised in NON_FINITE_BY_SPELLING else None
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
