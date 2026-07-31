from __future__ import annotations

from typing import ClassVar

from pydantic import BaseModel, ConfigDict


class Config(BaseModel):
    """A key nobody claims is ignored: no package sees the whole file."""

    model_config = ConfigDict(extra="forbid")

    key: ClassVar[str]
