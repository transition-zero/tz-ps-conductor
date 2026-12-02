from __future__ import annotations

import importlib.machinery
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
    def _validate_path(cls, value: Path | None) -> Path | None:
        if value is None:
            raise ValueError("leave the field out rather than give it as null")
        if "\x00" in str(value):
            raise ValueError("a path cannot hold a NUL character")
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


def configure_gurobi(config: GurobiConfig) -> Path | None:
    """Must run before ``PyPSASolver`` is created or anything imports ``gurobipy``. The
    licence variable is set even to a missing licence file, so the file Gurobi reads and
    the file the solve options check are the same one. When ``gurobipy`` cannot be found in
    the package folder, the variable is cleared, so neither another ``gurobipy`` on the
    path nor an inherited licence is offered. Returns the licence file published, or
    ``None`` when none was."""
    if config.package_path is None or config.licence_file is None:
        return None
    package = str(config.package_path)
    if importlib.machinery.PathFinder.find_spec("gurobipy", [package]) is None:
        logger.warning(
            "gurobipy cannot be found in the Gurobi package folder %s; Gurobi is not offered",
            package,
        )
        os.environ.pop(_LICENCE_FILE_VARIABLE, None)
        return None
    sys.path[:] = [package, *(entry for entry in sys.path if entry != package)]
    # os.path, not Path: on Python 3.13 Path.is_file raises under a folder it cannot read.
    if not os.path.isfile(config.licence_file):
        logger.warning(
            "the Gurobi licence file %s does not exist or cannot be read; Gurobi is not "
            "offered until it does",
            config.licence_file,
        )
    else:
        try:
            with open(config.licence_file, "rb"):
                pass
        except OSError:
            logger.warning(
                "the Gurobi licence file %s cannot be read; a solve with Gurobi fails "
                "until it can be",
                config.licence_file,
            )
    os.environ[_LICENCE_FILE_VARIABLE] = str(config.licence_file)
    return config.licence_file
