"""Config-driven access to the tz_ps_datawarehouse JSON adapters.

TZ_PS_COMPOSER_CONFIG selects and configures the warehouse backend: unset,
data lives under ~/tz_ps_composer; set, its value is either a JSON object
directly or a path to a JSON file containing one. Only the JSON backend is
supported today - a future git-backed backend is an additive change to
_WarehouseConfig.warehouse's Literal, not a breaking one.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError

_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"


class InvalidWarehouseConfigError(ValueError):
    """Raised when TZ_PS_COMPOSER_CONFIG doesn't resolve to a valid config."""


class _WarehouseConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    warehouse: Literal["JSON"]
    root_path: str


def _parse_config(raw: str) -> _WarehouseConfig:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        path = Path(raw)
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise InvalidWarehouseConfigError(
                f"{_ENV_VAR} is neither valid JSON nor a readable file path: {raw!r}"
            ) from exc
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InvalidWarehouseConfigError(
                f"{_ENV_VAR} points to {raw!r}, which does not contain valid JSON"
            ) from exc

    try:
        return _WarehouseConfig.model_validate(data)
    except ValidationError as exc:
        raise InvalidWarehouseConfigError(f"invalid {_ENV_VAR}: {exc}") from exc


def _resolve_root() -> Path:
    raw = os.environ.get(_ENV_VAR)
    if raw is None:
        return Path.home() / "tz_ps_composer"
    config = _parse_config(raw)
    return Path(config.root_path).expanduser()
