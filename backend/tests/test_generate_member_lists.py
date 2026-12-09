from __future__ import annotations

import importlib.util
import shutil
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND


def _load_generator() -> ModuleType:
    path = BACKEND / "ci_scripts" / "generate_member_lists.py"
    spec = importlib.util.spec_from_file_location("generate_member_lists", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gen = _load_generator()

_SHARED = "a shared package does not know about frameworks"
_APP = "the app imports no framework itself"
_DURABLE = (
    "tz_ps_durable_runner may only depend on tz_ps_models, tz_ps_ports, and tz_ps_datawarehouse"
)
_WAREHOUSE = "only the warehouse library names a storage adapter"
_OBJECT_STORE = "only the composition root names an object store adapter"
_FILES = ("pyproject.toml", "mutation.toml")


@pytest.fixture
def workspace(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    for path in [
        BACKEND / "pyproject.toml",
        BACKEND / "mutation.toml",
        *BACKEND.glob("libs/*/pyproject.toml"),
    ]:
        target = tmp_path / path.relative_to(BACKEND)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(path, target)
    monkeypatch.setattr(gen, "BACKEND_DIR", tmp_path)
    return tmp_path


def _add_member(workspace: Path, package: str, entry_points: str = "") -> None:
    member = workspace / "libs" / package
    member.mkdir()
    (member / "pyproject.toml").write_text(
        f'[project]\nname = "{package.replace("_", "-")}"\n{entry_points}', encoding="utf-8"
    )


def _add_framework(workspace: Path) -> None:
    _add_member(
        workspace,
        "tz_ps_third",
        '[project.entry-points."tz_ps_conductor.frameworks"]\nthird = "tz_ps_third:Third"\n',
    )
    _add_member(
        workspace,
        "tz_ps_files_third",
        '[project.entry-points."tz_ps_conductor.network_file_formats"]\n'
        'third = "tz_ps_files_third:ThirdFile"\n',
    )
    _add_member(
        workspace,
        "tz_ps_solver_third",
        '[project.entry-points."tz_ps_runner.solvers"]\nthird = "tz_ps_solver_third:Solver"\n'
        '[project.entry-points."tz_ps_conductor.library_loggers"]\nthird = "thirdlib.solve"\n',
    )


def _read(workspace: Path) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    document = tomllib.loads((workspace / "pyproject.toml").read_text("utf-8"))
    contracts = document["tool"]["importlinter"]["contracts"]
    return document, {contract["name"]: contract for contract in contracts}


def _list_third(names: list[str]) -> list[str]:
    return [name for name in names if "third" in name]


def test_the_committed_lists_match_the_members() -> None:
    assert gen.main(["--check"]) == 0


def test_a_new_framework_joins_every_list(workspace: Path) -> None:
    # Arrange
    _add_framework(workspace)

    # Act
    gen.main([])

    # Assert
    everything = ["tz_ps_files_third", "tz_ps_solver_third", "tz_ps_third"]
    document, contracts = _read(workspace)
    tool = document["tool"]
    extras = document["project"]["optional-dependencies"]
    assert extras["third"] == ["tz-ps-third", "tz-ps-files-third", "tz-ps-solver-third"]
    assert extras["third-import"] == ["tz-ps-third", "tz-ps-files-third"]
    assert _list_third(tool["mypy"]["mypy_path"]) == [f"libs/{name}/src" for name in everything]
    assert _list_third(tool["importlinter"]["root_packages"]) == everything
    assert _list_third(tool["coverage"]["run"]["source"]) == everything
    assert {name.replace("-", "_") for name in tool["uv"]["sources"]} >= set(everything)
    for name in (_SHARED, _APP):
        assert _list_third(contracts[name]["forbidden_modules"]) == ["thirdlib", *everything]
    assert _list_third(contracts[_SHARED]["source_modules"]) == []
    assert _list_third(contracts[_DURABLE]["forbidden_modules"]) == everything
    for name in (_WAREHOUSE, _OBJECT_STORE):
        assert _list_third(contracts[name]["source_modules"]) == everything[:2]
    for name, package in (
        ("a solver must not import the warehouse", "tz_ps_solver_third"),
        ("a framework package does not know the expression grammar", "tz_ps_third"),
    ):
        assert _list_third(contracts[name]["source_modules"]) == [package]
    layers = contracts["packages are layered"]["layers"]
    assert [_list_third(row.split(" | ")) for row in _list_third(layers)] == [
        ["tz_ps_solver_third"],
        ["tz_ps_files_third"],
        ["tz_ps_third"],
    ]
    mutation = tomllib.loads((workspace / "mutation.toml").read_text("utf-8"))
    assert _list_third([package["name"] for package in mutation["packages"]]) == everything


def test_the_check_fails_until_the_lists_are_written(
    workspace: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _add_framework(workspace)
    before = (workspace / "pyproject.toml").read_text("utf-8")

    assert gen.main(["--check"]) == 1
    assert "make member-lists" in capsys.readouterr().out
    assert (workspace / "pyproject.toml").read_text("utf-8") == before
    assert gen.main([]) == 0
    assert gen.main(["--check"]) == 0


def test_a_deleted_package_leaves_the_written_lists_and_the_rest_is_named(
    workspace: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    shutil.rmtree(workspace / "libs" / "tz_ps_solver_calliope")

    # Act
    exit_code = gen.main([])

    # Assert
    document, _ = _read(workspace)
    assert "tz_ps_solver_calliope" not in str(document["tool"]["importlinter"])
    assert document["project"]["optional-dependencies"]["calliope"] == [
        "tz-ps-calliope",
        "tz-ps-files-calliope",
    ]
    assert exit_code == 1
    assert [line.strip() for line in capsys.readouterr().out.splitlines()[1:]] == [
        "pyproject.toml: tool.uv.sources: tz-ps-solver-calliope",
        "mutation.toml: packages.name: tz_ps_solver_calliope",
        "mutation.toml: packages.path: tz_ps_solver_calliope",
    ]
    assert gen.main(["--check"]) == 1


def test_a_deleted_package_is_named_where_a_requirement_gives_it_an_extra(
    workspace: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = workspace / "pyproject.toml"
    table = "[project.optional-dependencies]\n"
    text = path.read_text("utf-8")
    path.write_text(text.replace(table, f'{table}x = ["tz-ps-gone[y]"]\n'), encoding="utf-8")

    assert gen.main(["--check"]) == 1
    assert "optional-dependencies.x: tz-ps-gone" in capsys.readouterr().out


def test_two_frameworks_that_need_one_extra_are_refused(workspace: Path) -> None:
    for package in ("tz_ps_third", "tz_ps_third_import"):
        _add_member(
            workspace,
            package,
            f'[project.entry-points."tz_ps_conductor.frameworks"]\nx = "{package}:Third"\n',
        )

    with pytest.raises(ValueError, match="tz_ps_third_import needs an extra"):
        gen.main([])


@pytest.mark.parametrize("name", [_SHARED, _APP, _DURABLE])
def test_a_ban_added_by_hand_is_kept(workspace: Path, name: str) -> None:
    # Arrange
    path = workspace / "pyproject.toml"
    text = path.read_text("utf-8")
    start = text.index(f'name = "{name}"')
    at = text.index("forbidden_modules = [", start) + len("forbidden_modules = [")
    path.write_text(f'{text[:at]}\n    "sqlalchemy",{text[at:]}', encoding="utf-8")

    # Act
    gen.main([])

    # Assert
    _, contracts = _read(workspace)
    assert "sqlalchemy" in contracts[name]["forbidden_modules"]


def test_a_logging_library_that_shared_code_depends_on_is_not_banned(workspace: Path) -> None:
    _add_framework(workspace)
    path = workspace / "libs" / "tz_ps_solver_third" / "pyproject.toml"
    with path.open("a", encoding="utf-8") as file:
        file.write('files = "fsspec.asyn"\n')

    gen.main([])

    _, contracts = _read(workspace)
    assert "fsspec" not in contracts[_SHARED]["forbidden_modules"]
    assert "thirdlib" in contracts[_SHARED]["forbidden_modules"]


@pytest.mark.parametrize("pattern", ["tz_ps_solver_*", "tz_ps_solver_[a-z]*"])
def test_a_glob_over_packages_is_no_deleted_package(workspace: Path, pattern: str) -> None:
    path = workspace / "pyproject.toml"
    table = "[tool.ruff.lint.per-file-ignores]\n"
    text = path.read_text("utf-8")
    assert table in text
    globbed = text.replace(table, f'{table}"libs/{pattern}/tests/**" = ["B"]\n')
    path.write_text(globbed, encoding="utf-8")

    assert gen.main(["--check"]) == 0


def test_an_extra_that_another_package_holds_is_refused(workspace: Path) -> None:
    _add_member(
        workspace,
        "tz_ps_git",
        '[project.entry-points."tz_ps_conductor.frameworks"]\ngit = "tz_ps_git:Git"\n',
    )

    with pytest.raises(ValueError, match="the extra 'git' of tz-ps-git may hold only"):
        gen.main([])


@pytest.mark.parametrize(
    ("written", "rewritten"),
    [
        ("\nmypy_path = [", "\nmypy_path  = ["),
        ("\n[tool.uv.sources]\n", "\n[tool.uv.sources] # a\n"),
        ("\nmypy_path = [", "\nmypy_path = [ # a"),
        ("\n[tool.mypy]\n", '\n[tool.other]\ntext = """\n[tool.mypy]\n"""\n\n[tool.mypy]\n'),
    ],
)
def test_a_list_it_cannot_edit_is_refused_and_nothing_is_written(
    workspace: Path, written: str, rewritten: str
) -> None:
    # Arrange
    _add_framework(workspace)
    path = workspace / "pyproject.toml"
    text = path.read_text("utf-8")
    assert text.count(written) == 1
    path.write_text(text.replace(written, rewritten), encoding="utf-8")
    before = {name: (workspace / name).read_text("utf-8") for name in _FILES}

    # Act
    with pytest.raises(ValueError, match="cannot edit a list"):
        gen.main([])

    # Assert
    assert {name: (workspace / name).read_text("utf-8") for name in _FILES} == before


def test_a_package_that_is_no_framework_s_is_shared(workspace: Path) -> None:
    _add_member(workspace, "tz_ps_third")

    gen.main([])

    _, contracts = _read(workspace)
    assert "tz_ps_third" in contracts[_SHARED]["source_modules"]
    assert "tz_ps_third" not in contracts[_SHARED]["forbidden_modules"]


_SOLVER = '[project.entry-points."tz_ps_runner.solvers"]\nthird = "third:Solver"\n'


@pytest.mark.parametrize(
    ("package", "entry_points", "message"),
    [
        ("tz_ps_solver_third", _SOLVER, "needs a framework package named tz_ps_third"),
        ("tz_ps_third_solver", _SOLVER, "name it tz_ps_solver_<framework>"),
    ],
)
def test_a_solver_is_named_for_its_framework(
    workspace: Path, package: str, entry_points: str, message: str
) -> None:
    _add_member(workspace, package, entry_points)

    with pytest.raises(ValueError, match=message):
        gen.main([])


def test_a_framework_s_solver_that_declares_no_solver_is_refused(workspace: Path) -> None:
    _add_framework(workspace)
    shutil.rmtree(workspace / "libs" / "tz_ps_solver_third")
    _add_member(workspace, "tz_ps_solver_third")

    with pytest.raises(ValueError, match="tz_ps_solver_third declares no tz_ps_runner.solvers"):
        gen.main([])


def test_a_framework_package_whose_project_has_another_name_is_refused(workspace: Path) -> None:
    _add_framework(workspace)
    path = workspace / "libs" / "tz_ps_third" / "pyproject.toml"
    path.write_text(path.read_text("utf-8").replace("tz-ps-third", "tz-ps-thrid"), encoding="utf-8")

    with pytest.raises(ValueError, match="name the project tz-ps-third"):
        gen.main([])
