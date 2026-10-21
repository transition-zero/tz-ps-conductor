from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from tz_ps_calliope.math_yaml import load_calliope_yaml


@dataclass(frozen=True)
class MathExport:
    extra_math: list[str] = field(default_factory=list)
    math_paths: dict[str, str] = field(default_factory=dict)
    """Maths name -> a path relative to the model definition."""
    math_files: dict[str, Mapping[str, Any]] = field(default_factory=dict)
    """Relative path -> the content the solver writes there."""


def build_math_export(
    math: object, mode: str, appended: Mapping[str, Mapping[str, Any]] | None = None
) -> MathExport:
    """Calliope applies base, then the mode's maths, then ``extra_math`` in order, so a
    replacement for base or the mode is registered by path but not listed again.
    ``appended`` files are applied after every file ``math`` names; a name ``math`` already
    holds raises ValueError."""
    exported = MathExport()
    if math is not None:
        _add_network_math(exported, math, mode)
    for name, content in (appended or {}).items():
        if name in exported.math_paths or name in exported.extra_math:
            raise ValueError(f"Global math already holds an entry named {name!r}")
        path = f"math/{name}.yaml"
        exported.math_paths[name] = path
        exported.math_files[path] = content
        exported.extra_math.append(name)
    return exported


def _add_network_math(exported: MathExport, math: object, mode: str) -> None:
    content = load_calliope_yaml(math) if isinstance(math, str) else math
    if not isinstance(content, Mapping):
        raise ValueError("Global math is not a mapping from a maths name to its content")
    for name, entry in content.items():
        if entry is not None:
            path = f"math/{name}.yaml"
            exported.math_paths[name] = path
            exported.math_files[path] = entry
        if entry is None or name not in ("base", mode):
            exported.extra_math.append(name)
