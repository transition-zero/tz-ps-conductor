"""Value types for a run: one solve that produced one set of results, as against a
job, which is one attempt to execute it."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime

from pydantic import BaseModel, ConfigDict, JsonValue, model_validator

from tz_ps_models.errors import UnpinnedNetworkError
from tz_ps_models.types import RunId
from tz_ps_models.version import VersionId


class NetworkRef(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    name: str
    version_id: VersionId | None = None


def require_a_pinned_version(network: NetworkRef | None) -> NetworkRef | None:
    """A run's network must name the version it solved.

    ``version_id`` is optional on NetworkRef, so a solve against "latest" would record
    no version and its results could never be tied back to the input they answer for.
    """
    if network is not None and network.version_id is None:
        raise UnpinnedNetworkError(f"network {network.name!r} is named at no version")
    return network


class Run(BaseModel):
    """``network`` is None for a solve of a model that was never saved."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    run_id: RunId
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

    @model_validator(mode="after")
    def _a_named_network_pins_its_version(self) -> Run:
        require_a_pinned_version(self.network)
        return self
