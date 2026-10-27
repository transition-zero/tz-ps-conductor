from __future__ import annotations

import json
import os
import subprocess
import tomllib
from collections.abc import Iterator, Mapping, Sequence
from configparser import ConfigParser
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .processes import Finished, run_until
from .settings import Package, Settings, SettingsError

_SECTION = "mutmut"

# mutmut's own statuses, from mutmut.stats.status_by_exit_code, in the kit's words.
_STATUS = {
    "killed": "killed",
    "survived": "survived",
    "timeout": "timeout",
    "suspicious": "suspicious",
    "segfault": "suspicious",
    "no tests": "no_tests",
    "skipped": "skipped",
    "caught by type check": "invalid",
    "not checked": "not_run",
    "check was interrupted by user": "not_run",
}

# mutmut has no command that only generates mutants; these are the steps its `run` takes
# first, so they bind the kit to the mutmut version the lock file pins.
_GENERATE = """
from pathlib import Path
from mutmut.__main__ import (
    copy_also_copy_files, copy_src_dir, create_mutants, set_mutant_under_test,
    setup_source_paths, store_lines_covered_by_tests,
)
set_mutant_under_test("mutant_generation")
Path("mutants").mkdir(exist_ok=True)
copy_src_dir()
copy_also_copy_files()
setup_source_paths()
store_lines_covered_by_tests()
create_mutants(1)
"""


class MutantGenerationError(Exception):
    pass


@dataclass(frozen=True)
class MutantResult:
    mutant: str
    status: str
    function_hash: str
    original: Path
    mutated: Path
    spans: Mapping[str, Sequence[int]]


@contextmanager
def configure_mutmut(package: Package, settings: Settings) -> Iterator[None]:
    """mutmut reads its settings from the folder it runs in; the kit writes them into the
    package's setup.cfg for the run and puts the file back after."""
    _validate_no_pyproject_section(package)
    setup = package.path / "setup.cfg"
    original = setup.read_text(encoding="utf-8") if setup.exists() else None
    setup.write_text(_build_setup_cfg(original, package, settings), encoding="utf-8")
    try:
        yield
    finally:
        _restore(setup, original)


def run_mutmut(package: Package, settings: Settings, deadline: float) -> Finished:
    mutmut = settings.python.parent / "mutmut"
    command = [str(mutmut), "run", "--max-children", str(settings.limits.workers)]
    with configure_mutmut(package, settings):
        return run_until(command, cwd=package.path, env=os.environ, deadline=deadline)


def generate_mutants(package: Package, settings: Settings) -> None:
    with configure_mutmut(package, settings):
        completed = subprocess.run(
            [str(settings.python), "-c", _GENERATE],
            cwd=package.path,
            capture_output=True,
            text=True,
        )
    if completed.returncode != 0:
        raise MutantGenerationError(
            f"mutmut could not generate {package.name}'s mutants:\n{completed.stderr}"
        )


def list_mutant_results(package: Package) -> list[MutantResult]:
    from mutmut.stats import status_by_exit_code

    results: list[MutantResult] = []
    for meta in sorted(package.mutated_source.rglob("*.py.meta")):
        results.extend(_read_meta(package, meta, status_by_exit_code))
    return results


def _read_meta(package: Package, meta: Path, status_by_exit_code: Any) -> Iterator[MutantResult]:
    mutated = meta.with_suffix("")
    original = package.path / package.source / mutated.relative_to(package.mutated_source)
    document = json.loads(meta.read_text(encoding="utf-8"))
    spans = json.loads(mutated.with_name(mutated.name + ".spans").read_text(encoding="utf-8"))
    for mutant, exit_code in document["exit_code_by_key"].items():
        function = mutant.rpartition(".")[2].rpartition("__mutmut_")[0]
        yield MutantResult(
            mutant=mutant,
            status=_STATUS[status_by_exit_code[exit_code]],
            function_hash=document["hash_by_function_name"].get(function, ""),
            original=original,
            mutated=mutated,
            spans=spans["spans"],
        )


def _build_setup_cfg(original: str | None, package: Package, settings: Settings) -> str:
    parser = ConfigParser(interpolation=None)
    if original is not None:
        parser.read_string(original)
    parser[_SECTION] = _build_options(package, settings)
    lines: list[str] = []
    for section in parser.sections():
        lines.append(f"[{section}]")
        lines.extend(f"{key} = {_indent(value)}" for key, value in parser[section].items())
        lines.append("")
    return "\n".join(lines)


def _build_options(package: Package, settings: Settings) -> dict[str, str]:
    """A list goes one item to a line, which is how mutmut reads a list from setup.cfg; an
    empty one is left out, because mutmut would read it as one empty item."""
    ignored = [f"--ignore={path}" for path in package.ignore_tests]
    lists = {
        "source_paths": [package.source],
        "pytest_add_cli_args_test_selection": list(package.tests),
        "pytest_add_cli_args": [*settings.pytest_args, *ignored],
        "do_not_mutate": list(package.do_not_mutate),
        "do_not_mutate_patterns": list(settings.skip_patterns),
    }
    options = {key: "\n".join(values) for key, values in lists.items() if values}
    return options | {"process_isolation": "forkserver"}


def _indent(value: str) -> str:
    return value.replace("\n", "\n    ")


def _restore(setup: Path, original: str | None) -> None:
    if original is None:
        setup.unlink(missing_ok=True)
    else:
        setup.write_text(original, encoding="utf-8")


def _validate_no_pyproject_section(package: Package) -> None:
    pyproject = package.path / "pyproject.toml"
    if not pyproject.exists():
        return
    document = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    if _SECTION in document.get("tool", {}):
        raise SettingsError(
            f"{pyproject} has a [tool.mutmut] table, which mutmut reads before the kit's "
            "settings; move what it holds into the kit's settings"
        )
