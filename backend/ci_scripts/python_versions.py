# /// script
# requires-python = ">=3.13"
# ///
"""Emit the one Python version CI runs on, derived from ``requires-python``.

Writes a ``version=3.x`` line for ``$GITHUB_OUTPUT``.
"""

from __future__ import annotations

import re
import sys
import tomllib
from pathlib import Path

_PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"

# Only `>=3.x` and `<3.x` are understood; anything else raises rather than
# guessing a version from a specifier this cannot evaluate.
_CLAUSE = re.compile(r"(?P<operator>>=|<)3\.(?P<minor>\d+)")


def main() -> int:
    print(f"version={supported_version(read_requires_python())}")
    return 0


def read_requires_python() -> str:
    metadata = tomllib.loads(_PYPROJECT.read_text(encoding="utf-8"))
    requires_python: str = metadata["project"]["requires-python"]
    return requires_python


def supported_version(requires_python: str) -> str:
    oldest, beyond_newest = _bounds(requires_python)
    if beyond_newest - oldest != 1:
        raise ValueError(f"requires-python {requires_python!r} must admit exactly one 3.x")
    return f"3.{oldest}"


def _bounds(requires_python: str) -> tuple[int, int]:
    """The inclusive lower and exclusive upper 3.x minor."""
    minors: dict[str, int] = {}
    for clause in requires_python.split(","):
        operator, minor = _parse_clause(clause.strip())
        if operator in minors:
            raise ValueError(f"requires-python {requires_python!r} repeats {operator!r}")
        minors[operator] = minor
    if minors.keys() != {">=", "<"}:
        raise ValueError(f"requires-python {requires_python!r} needs a '>=' and a '<' clause")
    return minors[">="], minors["<"]


def _parse_clause(clause: str) -> tuple[str, int]:
    match = _CLAUSE.fullmatch(clause)
    if match is None:
        raise ValueError(f"unsupported requires-python clause {clause!r}")
    return match["operator"], int(match["minor"])


if __name__ == "__main__":
    sys.exit(main())
