from __future__ import annotations

import ast
import json
import re
import tomllib
from collections.abc import Iterator
from pathlib import Path
from typing import Any, TypeGuard

import pytest
from tz_ps_testing.paths import BACKEND


def _read_shared_contract() -> dict[str, Any]:
    with (BACKEND / "pyproject.toml").open("rb") as file:
        contracts = tomllib.load(file)["tool"]["importlinter"]["contracts"]
    contract: dict[str, Any] = next(
        contract
        for contract in contracts
        if contract["name"] == "a shared package does not know about frameworks"
    )
    return contract


_CONTRACT = _read_shared_contract()

_NAME = re.compile(
    "|".join(sorted({module.rsplit("_", 1)[-1] for module in _CONTRACT["forbidden_modules"]})),
    re.IGNORECASE,
)

# A word of one framework, as a whole part of a snake_case name. Not every word a framework
# has: `name`, `objective` and `load` are everyone's.
_WORD = re.compile(
    r"(?:^|_)(bus\d?|buses|carriers?|generators?|storage_units?|transformers?|tech_nodes?|techs?"
    r"|(?:marginal|capital|overnight)_cost|marginal_price|flow_(?:cap|in|out)"
    r"|[pse]_nom|[pse]_(?:min|max)_pu)(?=_|$)"
    r"|^(_nom|_pu|_opt|_extendable)$"
)

# Looked for inside a longer text, so only what is never English.
_PART = re.compile(
    r"\b(?:StorageUnit|LineType|TransformerType|GlobalConstraint|TechNode|bus\d"
    r"|(?:marginal|capital|overnight)_cost|marginal_price|flow_cap|[pse]_nom|[pse]_(?:min|max)_pu"
    r"|(?:Bus|Generator|Carrier|Link|buses|generators|carriers|links)\.[a-z]\w*)(?![a-z])"
)

# Python's own types.
_EVERYONES = {
    "Generator",
    "AsyncGenerator",
    "GeneratorExit",
    "GeneratorType",
    "NodeTransformer",
}

_WAREHOUSE = "libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound"
_HTTP = "libs/tz_ps_http/src/tz_ps_http"
_STORED_COLUMN = "the run values column, which an older app must still read"
_FROZEN = "a migration never changes"
_HELP = "help text that names an example"
_SHARED_GLYPH = "a glyph every framework shares"
_LEAK = "a leak to fix, on #2630"

# By file, the one word or phrase that may stay, and why. The rest of its text is scanned.
_ALLOWED: dict[str, dict[str, str]] = {
    "libs/tz_ps_models/src/tz_ps_models/run_values.py": {"bus": _STORED_COLUMN},
    "libs/tz_ps_solver_support/src/tz_ps_solver_support/_output_handover.py": {
        "bus": _STORED_COLUMN
    },
    f"{_WAREHOUSE}/_run_values.py": {"bus": _STORED_COLUMN},
    f"{_WAREHOUSE}/git_document_store/_expression_aggregates.py": {"bus": _STORED_COLUMN},
    f"{_WAREHOUSE}/postgresql/_migrations/versions/0007_name_the_method_a_run_runs.py": {
        "calliope": _FROZEN
    },
    f"{_WAREHOUSE}/sqlite/_migrations/versions/0017_name_the_method_a_run_runs.py": {
        "calliope": _FROZEN
    },
    "libs/tz_ps_models/src/tz_ps_models/component.py": {
        "transformer": _SHARED_GLYPH,
        "generator": _SHARED_GLYPH,
        "storage_unit": _SHARED_GLYPH,
        "carrier": _SHARED_GLYPH,
    },
    "libs/tz_ps_expressions/src/tz_ps_expressions/_generated/functions.json": {
        "generators for PyPSA": _HELP
    },
    f"{_HTTP}/routes.py": {
        "such as PyPSA's `solver`": _HELP,
        "buses.x": _HELP,
        "links.bus": _HELP,
    },
    f"{_HTTP}/mcp/server.py": {
        "a PyPSA Generator's Bus or a Calliope TechNode's": _HELP,
        "Conductor does not yet solve PyPSA multi-investment-period": "a limit, named as PyPSA's",
        "LineType": _LEAK,
    },
    f"{_HTTP}/mcp/chart_tools.py": {
        "carrier": _LEAK,
        "carriers": _LEAK,
        "Generator.p_nom": _LEAK,
        "StorageUnit.p_nom * StorageUnit.max_hours": _LEAK,
    },
    f"{_HTTP}/mcp/edit_tools.py": {"LineType": _LEAK},
    f"{_HTTP}/mcp/export_tools.py": {"pypsa-netcdf": _LEAK, "a PyPSA NetCDF file": _LEAK},
    "libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py": {"_opt": _LEAK},
}


def _list_shared_files() -> Iterator[Path]:
    for package in [*_CONTRACT["source_modules"], "tz_ps_app"]:
        root = BACKEND if package == "tz_ps_conductor" else BACKEND / "libs" / package
        source = root / "src" / package
        assert source.is_dir(), source
        for path in sorted(source.rglob("*")):
            if path.suffix in (".py", ".json") and "static" not in path.parts:
                yield path


def _find_in_identifier(name: str) -> set[str]:
    snake = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name).lower()
    words = {match[1] or match[2] for match in _WORD.finditer(snake)}
    return words | {found.lower() for found in _NAME.findall(name)}


def _find_in_text(text: str, allowed: dict[str, str]) -> set[str]:
    for phrase in allowed:
        if not phrase.isidentifier():
            text = re.sub(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", "", text)
    if re.fullmatch(r"\w+", text):
        return _find_in_identifier(text)
    return set(_NAME.findall(text)) | set(_PART.findall(text))


def _is_mcp_tool(node: ast.AST) -> TypeGuard[ast.FunctionDef | ast.AsyncFunctionDef]:
    return isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and any(
        isinstance(decorator, ast.Call)
        and isinstance(decorator.func, ast.Attribute)
        and decorator.func.attr == "tool"
        for decorator in node.decorator_list
    )


def _find_in_code(tree: ast.AST, allowed: dict[str, str]) -> Iterator[tuple[int, str]]:
    """A docstring may name a framework as an example, except an MCP tool's, which the server
    sends to the agent as the tool's description."""
    docstrings = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    for tool in filter(_is_mcp_tool, ast.walk(tree)):
        if isinstance(tool.body[0], ast.Expr):
            docstrings.discard(id(tool.body[0].value))
    for node in ast.walk(tree):
        found: set[str] = set()
        if isinstance(node, ast.Constant):
            if isinstance(node.value, str) and id(node) not in docstrings:
                found = _find_in_text(node.value, allowed)
        else:
            for field in ("id", "attr", "arg", "name", "asname"):
                name = getattr(node, field, None)
                if isinstance(name, str) and name not in _EVERYONES:
                    found |= _find_in_identifier(name)
        for word in sorted(found):
            yield getattr(node, "lineno", 0), word


def _list_json_texts(value: object) -> Iterator[str]:
    match value:
        case str():
            yield value
        case dict():
            for held in [*value, *value.values()]:
                yield from _list_json_texts(held)
        case list():
            for held in value:
                yield from _list_json_texts(held)


def _find_in_file(path: Path, relative: str) -> Iterator[tuple[int, str]]:
    allowed = _ALLOWED.get(relative, {})
    for name in _NAME.findall(relative):
        yield 0, name
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".py":
        yield from _find_in_code(ast.parse(text), allowed)
        return
    for held in _list_json_texts(json.loads(text)):
        for word in sorted(_find_in_text(held, allowed)):
            yield 0, word


def _list_leaks(path: Path) -> list[str]:
    relative = path.relative_to(BACKEND).as_posix()
    return [
        f"{relative}:{line}: {word}"
        for line, word in _find_in_file(path, relative)
        if word not in _ALLOWED.get(relative, {})
    ]


def test_no_shared_package_holds_a_framework_s_name_or_words() -> None:
    leaks = [leak for path in _list_shared_files() for leak in _list_leaks(path)]

    assert leaks == [], (
        "declare it on the framework or its component models, or, if it is not one "
        "framework's, give it a reason in _ALLOWED:\n" + "\n".join(leaks)
    )


@pytest.mark.parametrize(
    ("relative", "phrase"), [(file, phrase) for file, held in _ALLOWED.items() for phrase in held]
)
def test_every_exception_is_still_needed(
    monkeypatch: pytest.MonkeyPatch, relative: str, phrase: str
) -> None:
    # Arrange
    before = _list_leaks(BACKEND / relative)
    rest = {held: why for held, why in _ALLOWED[relative].items() if held != phrase}
    monkeypatch.setitem(_ALLOWED, relative, rest)

    # Act
    after = _list_leaks(BACKEND / relative)

    # Assert
    assert len(after) > len(before)


@pytest.mark.parametrize(
    ("code", "found"),
    [
        ('if name == "calliope": pass', ["calliope"]),
        ("from log import PYPSA as source", ["pypsa"]),
        ("register(pypsa=plugin)", ["pypsa"]),
        ('key = "bus"', ["bus"]),
        ('key = "Generator"', ["generator"]),
        ('switch = f"{capacity}_extendable"', ["_extendable"]),
        ("class Unit:\n    p_nom: float", ["p_nom"]),
        ("held = result.p_nom_opt", ["p_nom"]),
        ("P_NOM_OPT = 100", ["p_nom"]),
        ("class StorageUnit: pass", ["storage_unit"]),
        ("def list_names(by_carrier): pass", ["carrier"]),
        ('price = "the Bus.marginal_price"', ["Bus.marginal_price"]),
        ('def build():\n    """As PyPSA does."""', []),
        ('message = "Expected a capital_cost field"', ["capital_cost"]),
        ('message = "Unknown parameter p_nominal"', []),
        ('@server.tool()\ndef build():\n    """As PyPSA does."""', ["PyPSA"]),
        ("flow_index = is_extendable", []),
        ("def build() -> Generator[str]: ...", []),
    ],
)
def test_the_scan_finds_a_name_or_a_word_outside_a_docstring(code: str, found: list[str]) -> None:
    assert [word for _, word in _find_in_code(ast.parse(code), {})] == found


def test_an_allowed_phrase_leaves_the_rest_of_its_text_scanned() -> None:
    text = "such as PyPSA's `solver`. Skip this for Calliope."

    assert _find_in_text(text, {"such as PyPSA's": _HELP}) == {"Calliope"}
