from __future__ import annotations

from datetime import datetime
from typing import Any, ClassVar

from pydantic import BaseModel, ConfigDict, GetCoreSchemaHandler, field_validator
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


class AuthoringStep(BaseModel):
    """``step_key`` names the step within its workflow run, a loop pass included, such as
    ``raise-loop/3/save``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    workflow_run_id: str
    step_key: str

    @field_validator("workflow_run_id", "step_key")
    @classmethod
    def _validate_one_printable_line(cls, text: str) -> str:
        # A git commit trailer holds one line, and PostgreSQL cannot store the NUL character.
        if not text or not text.isprintable():
            raise ValueError(f"{text!r} is not one line of printable characters")
        return text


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

    authoring_step: AuthoringStep | None = None
    """The workflow step that wrote this version. A backend that keeps no genealogy holds
    it only on a network's first version, until the network's next write."""

    status: NetworkStatus = NetworkStatus.NOT_RUN
    """What the solve that wrote this version made of it.

    The same fact as ``NetworkModel.status``. Set once, by the adapter storing the
    network, from that network, so the two cannot be written apart.
    """
