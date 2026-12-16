from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_models.types import StorableText


class RunWarning(BaseModel):
    """Something a run that succeeded reports about its results."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    type: StorableText = Field(
        description="A slug the framework declares, spelled as a problem slug, so a client "
        "matches one word"
    )
    detail: StorableText
