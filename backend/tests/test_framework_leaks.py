"""What no import shows: a framework's name or words in a package every framework shares.
A rule that belongs to one framework goes on its ``Framework`` or component models."""

from __future__ import annotations

import ast
import re
import tomllib
from collections.abc import Iterator
from pathlib import Path

import pytest
from tz_ps_testing.paths import BACKEND

_NAME = re.compile(r"pypsa|calliope|linopy", re.IGNORECASE)

# Matched against a whole string. Not every word a framework has: `name`, `objective` and
# `load` are everyone's.
_WORD = re.compile(
    r"bus\d?|buses|carriers?|generators?|storage_?units?|transformers?"
    r"|global_?constraints?|tech_?nodes?|techs?"
    r"|(marginal|capital|overnight)_cost|marginal_price|flow_(cap|in|out)\w*"
    r"|\w*_(nom|pu|extendable|opt)(_\w+)?",
    re.IGNORECASE,
)

_WAREHOUSE = "libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound"
_HTTP = "libs/tz_ps_http/src/tz_ps_http"
_GLYPHS = "libs/tz_ps_models/src/tz_ps_models/component.py"
_STORED_COLUMN = "the run values column, which an older app must still read"
_FROZEN = "a migration never changes"
_HELP = "help text that names an example"
_SHARED_GLYPH = "a glyph every framework shares"
_LEAK = "a leak to fix, on #2630"
_ALLOWED = {
    ("libs/tz_ps_models/src/tz_ps_models/run_values.py", "bus"): _STORED_COLUMN,
    ("libs/tz_ps_solver_support/src/tz_ps_solver_support/_output_handover.py", "bus"): (
        _STORED_COLUMN
    ),
    (f"{_WAREHOUSE}/_run_values.py", "bus"): _STORED_COLUMN,
    (f"{_WAREHOUSE}/git_document_store/_expression_aggregates.py", "bus"): _STORED_COLUMN,
    (
        f"{_WAREHOUSE}/postgresql/_migrations/versions/0007_name_the_method_a_run_runs.py",
        "UPDATE runs SET method",
    ): _FROZEN,
    (
        f"{_WAREHOUSE}/sqlite/_migrations/versions/0017_name_the_method_a_run_runs.py",
        "UPDATE runs SET method",
    ): _FROZEN,
    (f"{_HTTP}/routes.py", "such as PyPSA's `solver`"): _HELP,
    (f"{_HTTP}/mcp/server.py", "a PyPSA Generator's Bus or a Calliope TechNode's"): _HELP,
    (f"{_HTTP}/mcp/server.py", "does not yet solve PyPSA"): _HELP,
    (f"{_HTTP}/mcp/result_tools.py", "global_constraints"): "the contract's name for them",
    (_GLYPHS, "transformer"): _SHARED_GLYPH,
    (_GLYPHS, "generator"): _SHARED_GLYPH,
    (_GLYPHS, "storage_unit"): _SHARED_GLYPH,
    (_GLYPHS, "carrier"): _SHARED_GLYPH,
    (f"{_HTTP}/mcp/chart_tools.py", "Carrier"): _LEAK,
    (f"{_HTTP}/mcp/chart_tools.py", "carrier"): _LEAK,
    (f"{_HTTP}/mcp/export_tools.py", "pypsa-netcdf"): _LEAK,
    ("libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py", "_opt"): _LEAK,
}
"""By file and a part of the string, why it may stay."""


def _list_shared_sources() -> list[Path]:
    with (BACKEND / "pyproject.toml").open("rb") as file:
        contracts = tomllib.load(file)["tool"]["importlinter"]["contracts"]
    shared = next(
        contract
        for contract in contracts
        if contract["name"] == "a shared package does not know about frameworks"
    )
    sources = [
        BACKEND / "src" / package
        if package == "tz_ps_conductor"
        else BACKEND / "libs" / package / "src" / package
        for package in [*shared["source_modules"], "tz_ps_app"]
    ]
    assert all(source.is_dir() for source in sources), sources
    return [path for source in sources for path in sorted(source.rglob("*.py"))]


def _find_leaks(tree: ast.AST) -> Iterator[tuple[int, str]]:
    """Each string and identifier that holds a framework's name, and each string that is one
    of its words. A docstring may name a framework as an example."""
    docstrings = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    for node in ast.walk(tree):
        match node:
            case ast.Constant(value=str(text)) if id(node) not in docstrings:
                if _NAME.search(text) or _WORD.fullmatch(text):
                    yield node.lineno, text
            case (
                ast.Name(id=name)
                | ast.Attribute(attr=name)
                | ast.arg(arg=name)
                | ast.FunctionDef(name=name)
                | ast.AsyncFunctionDef(name=name)
                | ast.ClassDef(name=name)
            ) if _NAME.search(name):
                yield node.lineno, name


def test_no_shared_package_holds_a_framework_s_name_or_words() -> None:
    leaks = []
    used = set()
    for path in _list_shared_sources():
        relative = path.relative_to(BACKEND).as_posix()
        for line, text in _find_leaks(ast.parse(path.read_text(encoding="utf-8"))):
            allowed = {key for key in _ALLOWED if key[0] == relative and key[1] in text}
            used |= allowed
            if not allowed:
                leaks.append(f"{relative}:{line}: {text!r}")

    assert leaks == []
    assert set(_ALLOWED) - used == set(), "no longer needed"


@pytest.mark.parametrize(
    ("code", "found"),
    [
        ('if name == "calliope": pass', ["calliope"]),
        ("PYPSA = 1", ["PYPSA"]),
        ('key = "bus"', ["bus"]),
        ('switch = f"{capacity}_extendable"', ["_extendable"]),
        ('def build():\n    """As PyPSA does."""', []),
        ('key = "name"', []),
    ],
)
def test_the_scan_finds_a_name_or_a_word_outside_a_docstring(code: str, found: list[str]) -> None:
    assert [text for _, text in _find_leaks(ast.parse(code))] == found
