from __future__ import annotations

import ast
import re
from collections.abc import Iterator
from pathlib import Path
from typing import NamedTuple

from tz_ps_testing.paths import BACKEND

VOCABULARY = BACKEND / "CLAUDE.md"
ALLOW_LIST = Path(__file__).resolve().parent / "function_verbs_allow_list.txt"
# A name can be added to the list together with a function that passes the other checks,
# so only this count refuses it. Lower it as the list shrinks; never raise it.
ALLOW_LIST_LENGTH = 227

# A property, a fixture, a route, an MCP tool and an override take their names from
# elsewhere: a noun by the naming rules, the route's `operation_id` in the contract, the
# tool name an MCP client calls, and the overridden library method.
_NOUN_DECORATORS = frozenset({"property", "cached_property", "computed_field", "fixture"})
_OVERRIDE_DECORATOR = "override"
_ROUTE_METHODS = frozenset({"get", "post", "put", "patch", "delete", "head", "options"})
# pytest collects `test_`, pydantic reserves `model_`, and alembic calls a revision's
# `upgrade` and `downgrade`.
_FOREIGN_PREFIXES = ("test_", "model_")
_MIGRATION_HOOKS = frozenset({"upgrade", "downgrade"})
# A step verb may lead only a function with this decorator, imported from one of these modules.
_STEP_DECORATOR = "step"
_STEP_MODULES = frozenset({"tz_ps_workflow", "tz_ps_workflow._step"})
# Each is recorded under 'The exceptions to every rule above' in backend/CLAUDE.md.
# `extra_functionality` is PyPSA's own hook name.
_EXCEPTIONS = frozenset(
    {
        "tz_ps_workflow._step:step",
        "tz_ps_workflow._loop_until:loop_until",
        "tz_ps_workflow._for_each:for_each",
        "tz_ps_workflow._arguments:bind_arguments",
        "tz_ps_workflow._loop_pass:LoopPass.previous",
        "tz_ps_workflow.three_valued:All",
        "tz_ps_workflow.three_valued:Any",
        "tz_ps_workflow.three_valued:Not",
    }
)
# `make grammar` writes the expression parser here, named by the grammar's rules.
_GENERATED_DIRECTORY = "_generated"


class _Function(NamedTuple):
    name: str
    is_step: bool


class _Vocabulary(NamedTuple):
    verbs: frozenset[str]
    step_verbs: frozenset[str]

    def admits(self, function: _Function) -> bool:
        verb = _leading_verb(function.name)
        return verb in self.verbs or (function.is_step and verb in self.step_verbs)


def _source_roots(backend: Path) -> list[Path]:
    return [backend / "src", *sorted(backend.glob("libs/*/src"))]


def _read_section(vocabulary: Path, heading: str) -> str:
    text = vocabulary.read_text(encoding="utf-8")
    return text.split(heading, 1)[1].split("\n#", 1)[0]


def _read_verbs(vocabulary: Path) -> _Vocabulary:
    table = _read_section(vocabulary, "### The verbs")
    verbs = {
        token.rstrip("_")
        for line in table.splitlines()
        if line.startswith("| `")
        for token in re.findall(r"`([a-z_]+)`", line.split("|")[1])
    }
    verbs.update(_read_verb_line(table, "**Domain verbs"))
    return _Vocabulary(frozenset(verbs), frozenset(_read_verb_line(table, "**Step verbs")))


def _read_verb_line(table: str, label: str) -> list[str]:
    line = next((line for line in table.splitlines() if line.startswith(label)), "")
    return re.findall(r"`([a-z]+)`", line)


def _read_allow_list(allow_list: Path) -> list[str]:
    return [
        line.strip()
        for line in allow_list.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]


def _decorator_name(decorator: ast.expr) -> str:
    target = decorator.func if isinstance(decorator, ast.Call) else decorator
    if isinstance(target, ast.Attribute):
        return target.attr
    return target.id if isinstance(target, ast.Name) else ""


def _takes_its_name_elsewhere(function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    for decorator in function.decorator_list:
        name = _decorator_name(decorator)
        if name in _NOUN_DECORATORS or name in ("setter", "deleter", _OVERRIDE_DECORATOR):
            return True
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        if (
            name in _ROUTE_METHODS
            and isinstance(target, ast.Attribute)
            and isinstance(target.value, ast.Name)
            and target.value.id == "router"
        ):
            return True
        if (
            name == "tool"
            and isinstance(target, ast.Attribute)
            and isinstance(target.value, ast.Name)
            and target.value.id == "server"
        ):
            return True
    return False


def _list_step_decorator_names(tree: ast.AST) -> frozenset[str]:
    return frozenset(
        alias.asname or alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.module in _STEP_MODULES
        for alias in node.names
        if alias.name == _STEP_DECORATOR
    )


def _is_step(function: ast.FunctionDef | ast.AsyncFunctionDef, step_names: frozenset[str]) -> bool:
    for decorator in function.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        if isinstance(target, ast.Name) and target.id in step_names:
            return True
    return False


def _iterate_named_functions(
    tree: ast.AST, step_names: frozenset[str], prefix: str = ""
) -> Iterator[tuple[_Function, str]]:
    for node in ast.iter_child_nodes(tree):
        if isinstance(node, ast.ClassDef):
            yield from _iterate_named_functions(node, step_names, f"{prefix}{node.name}.")
        elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            # A dunder: Python names it, not us.
            is_python_hook = node.name.startswith("__") and node.name.endswith("__")
            if not (
                is_python_hook
                or node.name.startswith(_FOREIGN_PREFIXES)
                or _takes_its_name_elsewhere(node)
            ):
                yield _Function(node.name, _is_step(node, step_names)), f"{prefix}{node.name}"
            yield from _iterate_named_functions(node, step_names, f"{prefix}{node.name}.")
        else:
            yield from _iterate_named_functions(node, step_names, prefix)


def _module_name(root: Path, source: Path) -> str:
    parts = source.relative_to(root).with_suffix("").parts
    return ".".join(parts[:-1] if parts[-1] == "__init__" else parts)


def _list_functions(backend: Path) -> dict[str, _Function]:
    """Answer each function's key, `module:Qualified.name`, mapped to its bare name."""
    functions: dict[str, _Function] = {}
    for root in _source_roots(backend):
        for source in sorted(root.rglob("*.py")):
            if _GENERATED_DIRECTORY in source.relative_to(root).parts:
                continue
            tree = ast.parse(source.read_text(encoding="utf-8"))
            module = _module_name(root, source)
            is_migration = "._migrations.versions." in module
            step_names = _list_step_decorator_names(tree)
            for function, qualified in _iterate_named_functions(tree, step_names):
                if not (is_migration and qualified in _MIGRATION_HOOKS):
                    functions[f"{module}:{qualified}"] = function
    return functions


def _leading_verb(name: str) -> str:
    return name.lstrip("_").split("_", 1)[0]


def _list_unknown_verb_problems(
    functions: dict[str, _Function], vocabulary: _Vocabulary, allowed: list[str]
) -> list[str]:
    passed = set(allowed) | _EXCEPTIONS
    return [
        f"{key}: `{_leading_verb(function.name)}` is not a verb in the table. Add it to the "
        "table under '### The verbs' in backend/CLAUDE.md, or rename the function."
        for key, function in sorted(functions.items())
        if key not in passed and not vocabulary.admits(function)
    ]


def _list_stale_allow_list_problems(
    functions: dict[str, _Function], vocabulary: _Vocabulary, allowed: list[str]
) -> list[str]:
    problems: list[str] = []
    for key in allowed:
        if key not in functions:
            problems.append(f"{key}: no longer exists. Delete its line from the allow list.")
        elif vocabulary.admits(functions[key]):
            problems.append(
                f"{key}: now leads with a verb in the table. Delete its line from the allow list."
            )
    return problems


def _list_allow_list_length_problems(allowed: list[str], pinned_length: int) -> list[str]:
    if len(allowed) > pinned_length:
        return [
            f"The allow list holds {len(allowed)} names, more than the {pinned_length} pinned, "
            "and it only shrinks. Delete the new line, then add the verb to the table under "
            "'### The verbs' in backend/CLAUDE.md, or rename the function."
        ]
    if len(allowed) < pinned_length:
        return [
            f"The allow list holds {len(allowed)} names, fewer than the {pinned_length} "
            f"pinned. Set ALLOW_LIST_LENGTH in backend/tests/test_function_verbs.py to "
            f"{len(allowed)}."
        ]
    return []


def _write_backend(backend: Path, source: str) -> None:
    (backend / "src" / "pkg").mkdir(parents=True)
    (backend / "src" / "pkg" / "mod.py").write_text(source, encoding="utf-8")
    (backend / "CLAUDE.md").write_text(
        "### The verbs\n\n| Verb | Means |\n| --- | --- |\n| `get_` | fetch |\n"
        "| `is_` / `has_` | a predicate |\n\n**Domain verbs:** `solve`.\n\n"
        "**Step verbs:** `check`.\n\n## Next\n",
        encoding="utf-8",
    )


def test_every_function_name_leads_with_a_verb_from_the_table() -> None:
    # Arrange
    functions = _list_functions(BACKEND)

    # Act
    problems = _list_unknown_verb_problems(
        functions, _read_verbs(VOCABULARY), _read_allow_list(ALLOW_LIST)
    )

    # Assert
    assert not problems, "\n".join(problems)


def test_each_exception_is_recorded_under_the_exceptions_to_every_rule_above() -> None:
    # Arrange
    section = _read_section(VOCABULARY, "### The exceptions to every rule above")

    # Act
    missing = sorted(key for key in _EXCEPTIONS if f"`{key.split(':', 1)[1]}`" not in section)

    # Assert
    assert not missing, missing


def test_the_allow_list_holds_only_names_that_exist_and_still_break_the_table() -> None:
    # Arrange
    functions = _list_functions(BACKEND)

    # Act
    problems = _list_stale_allow_list_problems(
        functions, _read_verbs(VOCABULARY), _read_allow_list(ALLOW_LIST)
    )

    # Assert
    assert not problems, "\n".join(problems)


def test_the_allow_list_is_as_long_as_its_pin() -> None:
    # Arrange
    allowed = _read_allow_list(ALLOW_LIST)

    # Act
    problems = _list_allow_list_length_problems(allowed, ALLOW_LIST_LENGTH)

    # Assert
    assert not problems, "\n".join(problems)


def test_an_unknown_verb_is_sent_to_the_table_or_a_rename(tmp_path: Path) -> None:
    # Arrange
    _write_backend(
        tmp_path,
        "class Store:\n"
        "    def get_value(self): ...\n"
        "    def fetch_value(self): ...\n"
        "    @property\n"
        "    def size(self): ...\n"
        "def solve(): ...\n"
        "def _is_ready(): ...\n",
    )

    # Act
    problems = _list_unknown_verb_problems(
        _list_functions(tmp_path), _read_verbs(tmp_path / "CLAUDE.md"), []
    )

    # Assert
    assert problems == [
        "pkg.mod:Store.fetch_value: `fetch` is not a verb in the table. Add it to the table "
        "under '### The verbs' in backend/CLAUDE.md, or rename the function."
    ]


def test_a_method_marked_override_keeps_the_library_s_name(tmp_path: Path) -> None:
    # Arrange
    _write_backend(
        tmp_path,
        "import logging\n"
        "import typing\n"
        "from typing import override\n"
        "class Handler(logging.Handler):\n"
        "    @override\n"
        "    def emit(self, record): ...\n"
        "    @typing.override\n"
        "    def flush(self): ...\n"
        "    def handle(self, record): ...\n",
    )

    # Act
    problems = _list_unknown_verb_problems(
        _list_functions(tmp_path), _read_verbs(tmp_path / "CLAUDE.md"), []
    )

    # Assert
    assert problems == [
        "pkg.mod:Handler.handle: `handle` is not a verb in the table. Add it to the table "
        "under '### The verbs' in backend/CLAUDE.md, or rename the function."
    ]


def test_an_mcp_tool_keeps_the_name_it_publishes(tmp_path: Path) -> None:
    # Arrange
    _write_backend(
        tmp_path,
        "def get_tools(server):\n"
        "    @server.tool()\n"
        "    def restore_version(): ...\n"
        "    def compare_versions(): ...\n",
    )

    # Act
    problems = _list_unknown_verb_problems(
        _list_functions(tmp_path), _read_verbs(tmp_path / "CLAUDE.md"), []
    )

    # Assert
    assert problems == [
        "pkg.mod:get_tools.compare_versions: `compare` is not a verb in the table. Add it to "
        "the table under '### The verbs' in backend/CLAUDE.md, or rename the function."
    ]


def test_a_step_verb_leads_only_the_name_of_a_workflow_step(tmp_path: Path) -> None:
    # Arrange
    _write_backend(
        tmp_path,
        "import other\n"
        "from tz_ps_workflow import step\n"
        "from tz_ps_workflow._step import step as workflow_step\n"
        "@step(name='testing.check', version=1)\n"
        "def check_predicate(): ...\n"
        "@workflow_step(name='testing.check_more', version=1)\n"
        "def check_more(): ...\n"
        "@other.step(name='other.check', version=1)\n"
        "def check_other(): ...\n"
        "def check_value(): ...\n",
    )

    # Act
    problems = _list_unknown_verb_problems(
        _list_functions(tmp_path), _read_verbs(tmp_path / "CLAUDE.md"), []
    )

    # Assert
    assert problems == [
        "pkg.mod:check_other: `check` is not a verb in the table. Add it to the table "
        "under '### The verbs' in backend/CLAUDE.md, or rename the function.",
        "pkg.mod:check_value: `check` is not a verb in the table. Add it to the table "
        "under '### The verbs' in backend/CLAUDE.md, or rename the function.",
    ]


def test_an_allow_list_entry_that_is_gone_or_now_passes_is_refused(tmp_path: Path) -> None:
    # Arrange
    _write_backend(tmp_path, "def get_value(): ...\ndef fetch_value(): ...\n")

    # Act
    problems = _list_stale_allow_list_problems(
        _list_functions(tmp_path),
        _read_verbs(tmp_path / "CLAUDE.md"),
        ["pkg.mod:fetch_value", "pkg.mod:get_value", "pkg.mod:renamed_away"],
    )

    # Assert
    assert problems == [
        "pkg.mod:get_value: now leads with a verb in the table. Delete its line from the "
        "allow list.",
        "pkg.mod:renamed_away: no longer exists. Delete its line from the allow list.",
    ]


def test_an_allow_list_longer_or_shorter_than_its_pin_is_refused() -> None:
    # Arrange
    allowed = ["pkg.mod:fetch_value", "pkg.mod:lookup_value"]

    # Act
    problems = [
        _list_allow_list_length_problems(allowed, pinned_length) for pinned_length in (1, 2, 3)
    ]

    # Assert
    assert problems == [
        [
            "The allow list holds 2 names, more than the 1 pinned, and it only shrinks. "
            "Delete the new line, then add the verb to the table under '### The verbs' in "
            "backend/CLAUDE.md, or rename the function."
        ],
        [],
        [
            "The allow list holds 2 names, fewer than the 3 pinned. Set "
            "ALLOW_LIST_LENGTH in backend/tests/test_function_verbs.py to 2."
        ],
    ]
