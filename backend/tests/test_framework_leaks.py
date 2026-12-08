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
    r"|(?:[pse]_)?nom|(?:[pse]_)?(?:min|max)_pu|[pq]_set)(?=_|$)"
    r"|^(line_types?|global_constraint)$"
    r"|^(_pu|_opt|_extendable)$"
)

# Looked for inside a longer text, so only what is never English.
_PART = re.compile(
    r"\b(?:StorageUnit|LineType|TransformerType|GlobalConstraint|TechNode|bus\d"
    r"|(?:marginal|capital|overnight)_cost|marginal_price|flow_cap|[pse]_nom|[pse]_(?:min|max)_pu"
    r"|[pq]_set"
    r"|(?:Bus|Generator|Carrier|Link|buses|generators|carriers|links)\.[a-z]\w*)(?![a-z])"
)

# Python's own types, unless a class here takes the name.
_EVERYONES = {"Generator", "AsyncGenerator"}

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
        "buses.x": _HELP,
        "links.bus": _HELP,
    },
    f"{_HTTP}/mcp/chart_tools.py": {
        "bus": _LEAK,
        "carrier": _LEAK,
        "carriers": _LEAK,
        "generator": _LEAK,
        "Generator.p_nom": _LEAK,
        "StorageUnit.p_nom * StorageUnit.max_hours": _LEAK,
        "Load.p_set": _LEAK,
    },
    f"{_HTTP}/mcp/edit_tools.py": {"bus": _LEAK, "generator": _LEAK, "generators": _LEAK},
    f"{_HTTP}/mcp/export_tools.py": {"pypsa-netcdf": _LEAK, "a PyPSA NetCDF file": _LEAK},
    "libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py": {"_opt": _LEAK},
}


def _iterate_shared_files() -> Iterator[Path]:
    for package in [*_CONTRACT["source_modules"], "tz_ps_app"]:
        root = BACKEND if package == "tz_ps_conductor" else BACKEND / "libs" / package
        source = root / "src" / package
        assert source.is_dir(), source
        for path in sorted(source.rglob("*")):
            if path.suffix in (".py", ".json") and "static" not in path.relative_to(source).parts:
                yield path


def _find_in_identifier(name: str) -> set[str]:
    snake = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name).lower()
    words = {match[match.lastindex or 0] for match in _WORD.finditer(snake)}
    return words | {found.lower() for found in _NAME.findall(name)}


def _find_in_text(text: str, allowed: dict[str, str]) -> set[str]:
    for phrase in allowed:
        if not phrase.isidentifier():
            text = re.sub(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", ".", text)
    if re.fullmatch(r"\w+", text):
        return _find_in_identifier(text)
    found = set(_NAME.findall(text)) | set(_PART.findall(text))
    codes = [text] if re.fullmatch(r"\S+", text) else re.findall(r"`+([^`]+)`+", text)
    for code in codes:
        for name in re.findall(r"\w+", code):
            found |= _find_in_identifier(name)
    return found


def _is_registered_with_mcp(node: ast.AST) -> TypeGuard[ast.FunctionDef | ast.AsyncFunctionDef]:
    return isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and any(
        isinstance(decorator, ast.Call)
        and isinstance(decorator.func, ast.Attribute)
        and decorator.func.attr in ("tool", "prompt", "resource")
        for decorator in node.decorator_list
    )


def _iterate_in_code(
    tree: ast.AST, allowed: dict[str, str], *, is_mcp: bool = False
) -> Iterator[tuple[int, str]]:
    """A docstring may name a framework as an example, except one that the MCP server may send
    to the agent as a description, as it does a class's in a tool's schema."""
    docstrings = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
    for node in ast.walk(tree):
        if (
            _is_registered_with_mcp(node) or (is_mcp and isinstance(node, ast.ClassDef))
        ) and isinstance(node.body[0], ast.Expr):
            docstrings.discard(id(node.body[0].value))
    for node in ast.walk(tree):
        found: set[str] = set()
        if isinstance(node, ast.Constant):
            if isinstance(node.value, str) and id(node) not in docstrings:
                found = _find_in_text(node.value, allowed)
        else:
            for field in ("id", "attr", "arg", "name", "asname"):
                name = getattr(node, field, None)
                if isinstance(name, str) and (
                    isinstance(node, ast.ClassDef) or name not in _EVERYONES
                ):
                    found |= _find_in_identifier(name)
        for word in sorted(found):
            yield getattr(node, "lineno", 0), word


def _iterate_json_texts(value: object) -> Iterator[str]:
    match value:
        case str():
            yield value
        case dict():
            for held in [*value, *value.values()]:
                yield from _iterate_json_texts(held)
        case list():
            for held in value:
                yield from _iterate_json_texts(held)


def _iterate_in_file(path: Path, relative: str) -> Iterator[tuple[int, str]]:
    allowed = _ALLOWED.get(relative, {})
    for name in _NAME.findall(relative):
        yield 0, name
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".py":
        yield from _iterate_in_code(ast.parse(text), allowed, is_mcp="/mcp/" in relative)
        return
    for held in _iterate_json_texts(json.loads(text)):
        for word in sorted(_find_in_text(held, allowed)):
            yield 0, word


def _list_leaks(path: Path) -> list[str]:
    relative = path.relative_to(BACKEND).as_posix()
    return [
        f"{relative}:{line}: {word}"
        for line, word in _iterate_in_file(path, relative)
        if word not in _ALLOWED.get(relative, {})
    ]


def test_no_shared_package_holds_a_framework_s_name_or_words() -> None:
    paths = list(_iterate_shared_files())
    leaks = [leak for path in paths for leak in _list_leaks(path)]

    assert {BACKEND / file for file in _ALLOWED} <= set(paths)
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
        ('limit = f"{quantity}_max_pu"', ["max_pu"]),
        ('solved = f"{quantity}_nom_opt"', ["nom"]),
        ("limit = capacity_max_pu", ["max_pu"]),
        ('kind = "GlobalConstraint"', ["global_constraint"]),
        ('kind = "LineType"', ["line_type"]),
        ('help = "Pick a LineType first."', ["LineType"]),
        ('kind = "TechNode"', ["tech_node"]),
        ('help = "Pick a TechNode first."', ["TechNode"]),
        ("limit = node.flow_cap", ["flow_cap"]),
        ("demand = load.p_set", ["p_set"]),
        ('help = "Expected a p_set field."', ["p_set"]),
        ('formula = "supply(Generator)"', ["generator"]),
        ('url = "/generators"', ["generators"]),
        ('source = "linopy"', ["linopy"]),
        ('help = "Group by ``bus`` or ``zone``."', ["bus"]),
        ('help = "Use `supply(Generator)`."', ["generator"]),
        ('help = "Take the bus to work."', []),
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
        ('@server.prompt()\ndef build():\n    """As PyPSA does."""', ["PyPSA"]),
        ('@server.resource("a://b")\ndef build():\n    """As PyPSA does."""', ["PyPSA"]),
        ("flow_index = is_extendable", []),
        ("def build() -> Generator[str]: ...", []),
        ("from collections.abc import AsyncGenerator", []),
        ("class Generator: pass", ["generator"]),
    ],
)
def test_the_scan_finds_a_framework_s_name_or_words(code: str, found: list[str]) -> None:
    assert [word for _, word in _iterate_in_code(ast.parse(code), {})] == found


@pytest.mark.parametrize(("relative", "found"), [("src/mcp/a.py", ["PyPSA"]), ("src/a.py", [])])
def test_the_scan_reads_a_class_docstring_only_under_mcp(
    tmp_path: Path, relative: str, found: list[str]
) -> None:
    path = tmp_path / "a.py"
    path.write_text('class Span:\n    """As PyPSA does."""', encoding="utf-8")

    assert [word for _, word in _iterate_in_file(path, relative)] == found


def test_the_scan_reads_a_file_s_name(tmp_path: Path) -> None:
    path = tmp_path / "pypsa_reader.py"
    path.touch()

    assert list(_iterate_in_file(path, "src/pypsa_reader.py")) == [(0, "pypsa")]


def test_an_allowed_phrase_leaves_the_rest_of_its_text_scanned() -> None:
    text = "such as PyPSA's `solver`. Skip this for Calliope."

    assert _find_in_text(text, {"such as PyPSA's": _HELP}) == {"Calliope"}


def test_an_allowed_phrase_leaves_the_rest_of_a_code_string_scanned() -> None:
    assert _find_in_text("links.bus,Generator", {"links.bus": _HELP}) == {"generator"}


def test_the_scan_reads_json_keys_and_values(tmp_path: Path) -> None:
    path = tmp_path / "a.json"
    path.write_text('{"held": [{"pypsa": "calliope"}]}', encoding="utf-8")

    assert [word for _, word in _iterate_in_file(path, "src/a.json")] == ["pypsa", "calliope"]


def test_an_allowed_phrase_in_backticks_leaves_the_next_ones_scanned() -> None:
    text = "``Generator.p_nom``, or ``bus``"

    assert _find_in_text(text, {"Generator.p_nom": _LEAK}) == {"bus"}
