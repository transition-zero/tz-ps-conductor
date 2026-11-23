from __future__ import annotations

import ast
from collections.abc import Iterator
from enum import StrEnum
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
_CONFIGURING_METHODS = frozenset({"addHandler", "setLevel"})
_UNSHIPPED_PACKAGE = "tz_ps_testing"


class _Target(StrEnum):
    OURS = "ours"
    OTHER = "other"


def _classify_logger_call(call: ast.Call) -> _Target | None:
    if not (isinstance(call.func, ast.Attribute) and call.func.attr == "getLogger"):
        return None
    if not call.args:
        return _Target.OURS
    argument = call.args[0]
    if isinstance(argument, ast.Name) and argument.id == "__name__":
        return _Target.OURS
    if isinstance(argument, ast.Constant) and isinstance(argument.value, str):
        is_ours = argument.value in ("", "root") or argument.value.startswith("tz_ps")
        return _Target.OURS if is_ours else _Target.OTHER
    return _Target.OTHER


def _find_bindings(scope: ast.AST, name: str) -> list[ast.expr]:
    return [
        node.value
        for node in ast.walk(scope)
        if isinstance(node, ast.Assign)
        and any(isinstance(target, ast.Name) and target.id == name for target in node.targets)
    ] + [
        node.value
        for node in ast.walk(scope)
        if isinstance(node, ast.AnnAssign)
        and node.value is not None
        and isinstance(node.target, ast.Name)
        and node.target.id == name
    ]


def _classify_receiver(receiver: ast.expr, scopes: list[ast.AST]) -> _Target | None:
    """``None`` for a receiver this cannot resolve, such as a logger named by a loop
    variable: the guard reads a literal name or ``__name__``, never a computed one."""
    if isinstance(receiver, ast.Attribute) and receiver.attr == "root":
        return _Target.OURS
    if isinstance(receiver, ast.Call):
        return _classify_logger_call(receiver)
    if not isinstance(receiver, ast.Name):
        return None
    for scope in reversed(scopes):
        bindings = _find_bindings(scope, receiver.id)
        if bindings:
            targets = {_classify_receiver(binding, []) for binding in bindings}
            return _Target.OURS if _Target.OURS in targets else None
    return None


def _is_the_package_logger(receiver: ast.expr) -> bool:
    return (
        isinstance(receiver, ast.Call)
        and _classify_logger_call(receiver) is _Target.OURS
        and len(receiver.args) == 1
        and isinstance(receiver.args[0], ast.Name)
        and receiver.args[0].id == "__name__"
    )


def _is_the_init_null_handler(path: Path, call: ast.Call) -> bool:
    return (
        path.name == "__init__.py"
        and path.parent.parent.name == "src"
        and isinstance(call.func, ast.Attribute)
        and _is_the_package_logger(call.func.value)
        and len(call.args) == 1
        and isinstance(call.args[0], ast.Call)
        and isinstance(call.args[0].func, ast.Attribute)
        and call.args[0].func.attr == "NullHandler"
    )


def _iterate_configurations(
    path: Path, node: ast.AST, scopes: list[ast.AST]
) -> Iterator[tuple[int, str]]:
    if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
        scopes = [*scopes, node]
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        method = node.func.attr
        if method == "basicConfig" or (
            method in _CONFIGURING_METHODS
            and _classify_receiver(node.func.value, scopes) is _Target.OURS
            and not _is_the_init_null_handler(path, node)
        ):
            yield node.lineno, method
    if isinstance(node, ast.Assign):
        for target in node.targets:
            if (
                isinstance(target, ast.Attribute)
                and target.attr == "propagate"
                and _classify_receiver(target.value, scopes) is _Target.OURS
            ):
                yield node.lineno, "propagate"
    for child in ast.iter_child_nodes(node):
        yield from _iterate_configurations(path, child, scopes)


def _list_library_configurations(backend: Path) -> list[str]:
    found = []
    for path in sorted(backend.glob("libs/*/src/**/*.py")):
        if path.relative_to(backend).parts[1] == _UNSHIPPED_PACKAGE:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        found += [
            f"{path.relative_to(backend)}:{line}: {what}"
            for line, what in _iterate_configurations(path, tree, [tree])
        ]
    return found


def test_no_library_configures_the_root_or_its_own_logger() -> None:
    """Only tz_ps_conductor adds handlers or sets levels on the root or a tz_ps_* logger;
    a library keeps to the NullHandler its __init__ installs. A library may still capture
    a third-party logger for a run log."""
    assert _list_library_configurations(BACKEND) == []


def _library_init(tmp_path: Path, source: str) -> Path:
    init = tmp_path / "libs" / "tz_ps_fake" / "src" / "tz_ps_fake" / "__init__.py"
    init.parent.mkdir(parents=True)
    init.write_text(source, encoding="utf-8")
    return tmp_path


def test_the_guard_catches_a_handler_on_an_annotated_logger(tmp_path: Path) -> None:
    # Arrange
    backend = _library_init(
        tmp_path,
        "import logging\n"
        "logger: logging.Logger = logging.getLogger(__name__)\n"
        "logger.addHandler(logging.StreamHandler())\n",
    )

    # Act
    found = _list_library_configurations(backend)

    # Assert
    assert len(found) == 1
    assert found[0].endswith(": addHandler")


def test_the_guard_catches_a_null_handler_on_the_root_logger(tmp_path: Path) -> None:
    # Arrange
    backend = _library_init(
        tmp_path, "import logging\nlogging.getLogger().addHandler(logging.NullHandler())\n"
    )

    # Act
    found = _list_library_configurations(backend)

    # Assert
    assert len(found) == 1
    assert found[0].endswith(": addHandler")
