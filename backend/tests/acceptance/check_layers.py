"""Fails when an executable specification or the DSL holds what belongs to a driver.

A feature file names no JSON body, URL path or status code, and a DSL module makes no
check: every check is the driver's. `make lint` runs this through pre-commit.

    uv run python tests/acceptance/check_layers.py
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

ACCEPTANCE = Path(__file__).resolve().parent

_FEATURE_PATTERNS = {
    "a JSON body": re.compile(r"[{}]"),
    "a URL path": re.compile(r"/api/"),
    "a status code": re.compile(
        r"\b(answers|returns|responds|status|code|HTTP)\s+(with\s+)?[1-5]\d\d\b", re.IGNORECASE
    ),
}
# `expect` is the HTTP driver's check; a DSL that calls it, or a check named the way an
# assertion library names one, is making the driver's check itself.
_CHECK_CALLS = re.compile(r"^(expect|should)(_|$)")


def list_violations(root: Path) -> list[str]:
    violations: list[str] = []
    for path in sorted((root / "features").glob("**/*.feature")):
        violations += _list_feature_violations(path)
    for path in sorted((root / "dsl").glob("**/*.py")):
        if not path.name.startswith("test_"):
            violations += _list_dsl_violations(path)
    return violations


def _list_feature_violations(path: Path) -> list[str]:
    violations: list[str] = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if line.lstrip().startswith("#"):
            continue
        violations += [
            f"{path}:{number}: a scenario names {what}: {line.strip()}"
            for what, pattern in _FEATURE_PATTERNS.items()
            if pattern.search(line)
        ]
    return violations


def _list_dsl_violations(path: Path) -> list[str]:
    violations: list[str] = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), filename=str(path))):
        if isinstance(node, ast.Assert):
            violations.append(f"{path}:{node.lineno}: the DSL asserts; a driver makes checks")
        elif isinstance(node, ast.Call):
            name = _name_called(node)
            if name is not None and _CHECK_CALLS.match(name):
                violations.append(
                    f"{path}:{node.lineno}: the DSL calls {name}(); a driver makes checks"
                )
    return violations


def _name_called(call: ast.Call) -> str | None:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return None


def main() -> int:
    violations = list_violations(ACCEPTANCE)
    for violation in violations:
        print(violation, file=sys.stderr)
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
