from __future__ import annotations

import hashlib
import re
from datetime import datetime
from typing import Annotated, Final, NamedTuple

from pydantic import AfterValidator, BaseModel, ConfigDict

from tz_ps_models.object_key import ObjectKey
from tz_ps_models.types import StorableText
from tz_ps_models.version import VersionId

_CODE_PREFIX: Final = "workflow-code"
_CODE_HASH: Final = re.compile(r"[0-9a-f]{64}")


def hash_workflow_code(text: str) -> str:
    """The SHA-256 of a workflow module's text in hex, which names the module on every
    backend, so it holds no colon."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _validate_code_hash(code_hash: str) -> str:
    """A stored hash names the file that holds the version's module, so text that is not
    a hash would send a read to a path of its own choosing."""
    if _CODE_HASH.fullmatch(code_hash) is None:
        raise ValueError(f"a workflow code hash must be 64 hex characters, not {code_hash!r}")
    return code_hash


CodeHash = Annotated[str, AfterValidator(_validate_code_hash)]


def build_workflow_code_key(code_hash: str) -> ObjectKey:
    """Where a run's module sits in the object store, and a stored version's on the
    backends that keep no file of their own."""
    return ObjectKey(f"{_CODE_PREFIX}/{code_hash}.py")


class WorkflowKey(NamedTuple):
    """The identity key for a stored workflow: (project, name). A NamedTuple, as
    ``NetworkKey`` is, so it is hashable and unpackable."""

    project: str
    name: str


class WorkflowCopiedFrom(BaseModel):
    """The version a copy's first version was copied from. Not ``CopiedFrom``, whose
    ``network`` field would name the wrong kind of record."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: str
    workflow: str
    version_id: VersionId


class WorkflowVersionInfo(BaseModel):
    """One version of a stored workflow. ``code_hash`` names the version's module, and is
    the hash a run of the same workflow writes, so a run and a version of one workflow
    name one module."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId
    version_number: int
    title: StorableText
    description: StorableText = ""
    created_at: datetime
    code_hash: CodeHash
    parent_version_id: VersionId | None = None

    author: StorableText | None = None
    """Who saved the version. Always None until the service has log-in: decision 9 of
    #1438."""

    restored_from: VersionId | None = None
    """The version a restore took this one's code from; None for every other write."""

    copied_from: WorkflowCopiedFrom | None = None
    """Set on a copy's first version alone."""


class WorkflowRecord(BaseModel):
    """A stored workflow read at one version.

    ``created_at`` belongs to the record and never moves; ``version`` is the version the
    record was read at.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: WorkflowKey
    created_at: datetime
    version: WorkflowVersionInfo
    version_count: int
    """How many versions the workflow has, whichever version it was read at."""


class WorkflowSave(BaseModel):
    """What a caller writes as a version, the module's own text included. The warehouse
    writes the code, so a save cannot name a module that is absent."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: WorkflowKey
    code: StorableText
    title: StorableText
    description: StorableText = ""

    @property
    def code_hash(self) -> str:
        """Worked out, never given, so no save can carry a hash that is not its text's."""
        return hash_workflow_code(self.code)
