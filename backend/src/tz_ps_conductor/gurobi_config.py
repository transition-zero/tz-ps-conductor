from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import ClassVar

from pydantic import ConfigDict, field_validator, model_validator
from tz_ps_models import Config

logger = logging.getLogger(__name__)

_LICENCE_FILE_VARIABLE = "GRB_LICENSE_FILE"


class GurobiConfig(Config):
    key: ClassVar[str] = "gurobi"

    model_config = ConfigDict(extra="forbid", frozen=True)

    package_path: Path | None = None
    licence_file: Path | None = None

    @field_validator("package_path", "licence_file")
    @classmethod
    def _validate_absolute(cls, value: Path | None) -> Path | None:
        if value is None:
            return None
        try:
            expanded = value.expanduser()
        except RuntimeError as exc:
            raise ValueError(f"{value}: {exc}") from exc
        if not expanded.is_absolute():
            raise ValueError(f"{value} is not an absolute path")
        return expanded

    @model_validator(mode="after")
    def _validate_both_or_neither(self) -> GurobiConfig:
        if (self.package_path is None) != (self.licence_file is None):
            raise ValueError("package_path and licence_file must be set together")
        return self


def configure_gurobi(config: GurobiConfig) -> None:
    """Must run before anything imports ``gurobipy`` or reads which solvers are licensed.
    The licence variable is set even to a missing file, so the file Gurobi reads and the
    file the solve options check are the same one."""
    if config.package_path is None or config.licence_file is None:
        return
    package = str(config.package_path)
    if not config.package_path.is_dir():
        logger.warning(
            "the Gurobi package folder %s does not exist; Gurobi is not offered", package
        )
    else:
        sys.path[:] = [package, *(entry for entry in sys.path if entry != package)]
    if not config.licence_file.is_file():
        logger.warning(
            "the Gurobi licence file %s does not exist; Gurobi is not offered until it does",
            config.licence_file,
        )
    os.environ[_LICENCE_FILE_VARIABLE] = str(config.licence_file)
