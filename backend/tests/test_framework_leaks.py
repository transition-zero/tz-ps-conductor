from __future__ import annotations

import ast
import re
import tomllib
from collections.abc import Iterator
from pathlib import Path

import pytest
from tz_ps_testing.paths import BACKEND

_NAME = re.compile(r"pypsa|calliope|linopy", re.IGNORECASE)

_NOMINAL = r"\w*_(nom|pu|extendable|opt)(_(min|max|mod|set|opt|extendable))?"

# Matched against a whole string or a whole lower-case identifier. Not every word a framework
# has: `name`, `objective` and `load` are everyone's.
_WORD = re.compile(
    r"bus\d?|buses|carriers?|generators?|storage_?units?|transformers?|tech_?nodes?|techs?"
    rf"|(marginal|capital|overnight)_cost|marginal_price|flow_(cap|in|out)(_\w+)?|{_NOMINAL}",
    re.IGNORECASE,
)

# Looked for inside a longer string, so only what is never English.
_PART = re.compile(
    r"\b(StorageUnit|LineType|TransformerType|GlobalConstraint|TechNode|bus\d|overnight_cost"
    rf"|marginal_(cost|price)|{_NOMINAL})\b"
)

_WAREHOUSE = "libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound"
_HTTP = "libs/tz_ps_http/src/tz_ps_http"
_GLYPHS = "libs/tz_ps_models/src/tz_ps_models/component.py"
_STORED_COLUMN = "the run values column, which an older app must still read"
_FROZEN = "a migration never changes"
_HELP = "help text that names an example"
_SHARED_GLYPH = "a glyph every framework shares"
_LEAK = "a leak to fix, on #2630"

# By file and the text, why it may stay. A key with a space in it need only be part of the text.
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
    (f"{_HTTP}/mcp/server.py", "does not yet solve PyPSA"): "a limit it names PyPSA for",
    (f"{_HTTP}/mcp/server.py", "a LineType's own values"): _LEAK,
    (
        "libs/tz_ps_expressions/src/tz_ps_expressions/_generated/functions.json",
        "generators for PyPSA",
    ): _HELP,
    (_GLYPHS, "transformer"): _SHARED_GLYPH,
    (_GLYPHS, "generator"): _SHARED_GLYPH,
    (_GLYPHS, "storage_unit"): _SHARED_GLYPH,
    (_GLYPHS, "carrier"): _SHARED_GLYPH,
    (f"{_HTTP}/mcp/chart_tools.py", "Carrier"): _LEAK,
    (f"{_HTTP}/mcp/chart_tools.py", "carrier"): _LEAK,
    (f"{_HTTP}/mcp/chart_tools.py", "carriers"): _LEAK,
    (f"{_HTTP}/mcp/export_tools.py", "pypsa-netcdf"): _LEAK,
    ("libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py", "_opt"): _LEAK,
}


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
    return [
        path
        for source in sources
        for path in sorted(source.rglob("*"))
        if path.suffix in (".py", ".json") and "static" not in path.parts
    ]


def _is_leak_in_text(text: str) -> bool:
    return bool(_NAME.search(text) or _WORD.fullmatch(text) or _PART.search(text))


def _is_leak_in_identifier(name: str) -> bool:
    return bool(_NAME.search(name) or (name.islower() and _WORD.fullmatch(name)))


def _find_leaks(tree: ast.AST) -> Iterator[tuple[int, str]]:
    """A docstring may name a framework as an example."""
    docstrings = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant):
            if (
                isinstance(node.value, str)
                and id(node) not in docstrings
                and _is_leak_in_text(node.value)
            ):
                yield node.lineno, node.value
            continue
        for field in ("id", "attr", "arg", "name", "asname"):
            name = getattr(node, field, None)
            if isinstance(name, str) and _is_leak_in_identifier(name):
                yield getattr(node, "lineno", 0), name


def _find_file_leaks(path: Path) -> Iterator[tuple[int, str]]:
    if _NAME.search(path.name):
        yield 0, path.name
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".py":
        yield from _find_leaks(ast.parse(text))
        return
    for line, held in enumerate(text.splitlines(), start=1):
        if _NAME.search(held):
            yield line, held.strip()


def _is_allowed(key: tuple[str, str], file: str, text: str) -> bool:
    return key[0] == file and (key[1] in text if " " in key[1] else key[1] == text)


def test_no_shared_package_holds_a_framework_s_name_or_words() -> None:
    leaks = []
    used = set()
    for path in _list_shared_sources():
        relative = path.relative_to(BACKEND).as_posix()
        for line, text in _find_file_leaks(path):
            allowed = {key for key in _ALLOWED if _is_allowed(key, relative, text)}
            used |= allowed
            if not allowed:
                leaks.append(f"{relative}:{line}: {text!r}")

    assert leaks == [], "declare it on the framework or its component models instead"
    assert set(_ALLOWED) - used == set(), "no longer needed"


@pytest.mark.parametrize(
    ("code", "found"),
    [
        ('if name == "calliope": pass', ["calliope"]),
        ("PYPSA = 1", ["PYPSA"]),
        ('key = "bus"', ["bus"]),
        ('switch = f"{capacity}_extendable"', ["_extendable"]),
        ("class Unit:\n    p_nom: float", ["p_nom"]),
        ("held = result.p_nom_opt", ["p_nom_opt"]),
        ("register(pypsa=plugin)", ["pypsa"]),
        ("from log import PYPSA as source", ["PYPSA"]),
        ('price = "Bus.marginal_price"', ["Bus.marginal_price"]),
        ("flow_index = is_opt_in", []),
        ('def build():\n    """As PyPSA does."""', []),
        ('key = "name"', []),
    ],
)
def test_the_scan_finds_a_name_or_a_word_outside_a_docstring(code: str, found: list[str]) -> None:
    assert [text for _, text in _find_leaks(ast.parse(code))] == found
