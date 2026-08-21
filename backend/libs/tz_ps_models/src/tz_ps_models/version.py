from __future__ import annotations

from datetime import datetime
from typing import NewType

from pydantic import BaseModel, ConfigDict

from tz_ps_models.types import NetworkStatus, RunId

VersionId = NewType("VersionId", str)


class VersionInfo(BaseModel):
    """Metadata for one saved version of a network: identity, a title/description
    (like a commit message), and when it was recorded."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId
    version_number: int
    title: str
    description: str = ""
    created_at: datetime
    parent_version_id: VersionId | None = None

    authoring_run_id: RunId | None = None
    """The run that wrote this version, or None when a person saved it."""

    status: NetworkStatus = NetworkStatus.NOT_RUN
    """What the solve that wrote this version made of it.

    The same fact as ``NetworkModel.status``, held here as well because a listing and a
    version history carry a VersionInfo and no model. Set once, by the adapter storing
    the network, from that network - so the two cannot be written apart.
    """
