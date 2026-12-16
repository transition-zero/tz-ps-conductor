from __future__ import annotations

from typing import ClassVar

from pydantic import BaseModel, ConfigDict


class Config(BaseModel):
    """A key nobody claims is ignored: no package sees the whole file."""

    # A value can carry a password, and pydantic otherwise repeats the raw input in every
    # validation error, which then reaches the startup error and the log. The outermost
    # model's setting decides, so a nested model's own setting cannot hide it.
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    key: ClassVar[str]
