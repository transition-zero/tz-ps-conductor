from __future__ import annotations

import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from tz_ps_solver_sienna.runtime import PROJECT

PINS_FILE: Final = PROJECT / "pins.toml"


@dataclass(frozen=True)
class Pins:
    image: str
    digest: str

    @property
    def reference(self) -> str:
        return f"{self.image}@{self.digest}"


def read_pins(path: Path = PINS_FILE) -> Pins:
    with path.open("rb") as file:
        document: dict[str, Any] = tomllib.load(file)
    return Pins(image=document["image"]["name"], digest=document["image"]["digest"])
