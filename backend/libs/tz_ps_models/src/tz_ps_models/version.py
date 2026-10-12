from __future__ import annotations

from datetime import datetime
from typing import Any, ClassVar

from pydantic import BaseModel, ConfigDict, GetCoreSchemaHandler
from pydantic_core import core_schema

from tz_ps_models.types import NetworkStatus


class VersionId(str):
    """A stored version's id. Values beginning with "@" are reserved sentinels, so a
    warehouse adapter must never mint an id that starts with one.
    """

    __slots__ = ()

    LATEST: ClassVar[VersionId]
    """The network's current version. What a save attaches to unless it names a parent.

    Compare with ``==``, never ``is``: pydantic rebuilds the value through validation,
    so identity does not survive a round trip.
    """

    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: Any, handler: GetCoreSchemaHandler
    ) -> core_schema.CoreSchema:
        return core_schema.no_info_after_validator_function(cls, core_schema.str_schema())


VersionId.LATEST = VersionId("@latest")


class CopiedFrom(BaseModel):
    """The version a network's first version was copied from. ``project`` is ``""`` for
    the reserved unassigned project, as on ``NetworkKey``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    network: str
    version_id: VersionId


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

    authoring_run_id: str | None = None
    """The run that wrote this version, or None when a person saved it."""

    restored_from: VersionId | None = None
    """The version a restore copied this one's content from; None for every other write,
    and always None on a backend that keeps no genealogy."""

    copied_from: CopiedFrom | None = None
    """Set on a copy's first version alone, and only by a backend that keeps genealogy."""

    authoring_import_id: str | None = None
    """The file import that created the network, set on its first version alone. A
    backend that keeps no genealogy holds it only until the network's next write."""

    status: NetworkStatus = NetworkStatus.NOT_RUN
    """What the solve that wrote this version made of it.

    The same fact as ``NetworkModel.status``. Set once, by the adapter storing the
    network, from that network, so the two cannot be written apart.
    """
