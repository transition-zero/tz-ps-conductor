from __future__ import annotations

import platform
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from tz_ps_solver_sienna.runtime import PROJECT

PINS_FILE: Final = PROJECT / "pins.toml"


@dataclass(frozen=True)
class Download:
    name: str
    """How a refusal names the download, such as ``Julia download``."""
    url: str
    sha256: str


@dataclass(frozen=True)
class Pins:
    juliaup_version: str
    julia_version: str
    downloads: dict[str, dict[str, Download]]
    """Each tool's downloads, keyed by platform, such as ``linux-x86_64``."""

    def find_download(self, tool: str, platform_key: str) -> Download | None:
        return self.downloads[tool].get(platform_key)


_DOWNLOAD_NAMES: Final = {"juliaup": "juliaup download", "julia": "Julia download"}


def read_pins(path: Path = PINS_FILE) -> Pins:
    with path.open("rb") as file:
        document: dict[str, Any] = tomllib.load(file)
    return Pins(
        juliaup_version=document["juliaup"]["version"],
        julia_version=document["julia"]["version"],
        downloads={
            tool: {
                key: Download(name, entry["url"], entry["sha256"])
                for key, entry in document[tool]["downloads"].items()
            }
            for tool, name in _DOWNLOAD_NAMES.items()
        },
    )


def find_platform_key() -> str:
    machine = {"amd64": "x86_64", "arm64": "aarch64"}.get(
        platform.machine().lower(), platform.machine().lower()
    )
    system = {"darwin": "macos", "win32": "windows"}.get(sys.platform, sys.platform)
    return f"{system}-{machine}"
