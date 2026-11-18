"""Mutation tests with mutmut, and the kill matrix an agent reads to add or remove tests.

    python -m ci_scripts.mutation_kit --settings mutation.toml plan
    python -m ci_scripts.mutation_kit --settings mutation.toml check [--package NAME]
    python -m ci_scripts.mutation_kit --settings mutation.toml coverage --output DIR \\
        [-- PYTEST_ARGUMENT...]
    python -m ci_scripts.mutation_kit --settings mutation.toml combine --shards DIR \\
        --expect COUNT --output DIR
    python -m ci_scripts.mutation_kit --settings mutation.toml mutate --package NAME \\
        --coverage DIR --output DIR
    python -m ci_scripts.mutation_kit --settings mutation.toml report --coverage DIR \\
        --packages DIR --output DIR

``plan`` imports only the standard library, so it runs before the project is installed.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Callable, Sequence
from pathlib import Path

from .settings import Settings, load_settings


def main(arguments: Sequence[str] | None = None) -> int:
    options = _build_parser().parse_args(arguments)
    settings = load_settings(Path(options.settings))
    command: Callable[[Settings, argparse.Namespace], int] = options.command
    return command(settings, options)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="mutation_kit")
    parser.add_argument("--settings", required=True)
    commands = parser.add_subparsers(required=True)
    commands.add_parser("plan").set_defaults(command=_plan)
    check = commands.add_parser("check")
    check.add_argument("--package")
    check.set_defaults(command=_check)
    coverage = commands.add_parser("coverage")
    coverage.add_argument("--output", required=True)
    coverage.add_argument("pytest_arguments", nargs="*")
    coverage.set_defaults(command=_coverage)
    combine = commands.add_parser("combine")
    for name in ("--shards", "--output"):
        combine.add_argument(name, required=True)
    combine.add_argument("--expect", required=True, type=int)
    combine.set_defaults(command=_combine)
    mutate = commands.add_parser("mutate")
    for name in ("--package", "--coverage", "--output"):
        mutate.add_argument(name, required=True)
    mutate.set_defaults(command=_mutate)
    report = commands.add_parser("report")
    for name in ("--coverage", "--packages", "--output"):
        report.add_argument(name, required=True)
    report.set_defaults(command=_report)
    return parser


def _plan(settings: Settings, options: argparse.Namespace) -> int:
    """Lines for ``$GITHUB_OUTPUT``."""
    packages = [
        {"name": package.name, "path": str(package.path.relative_to(settings.root))}
        for package in settings.packages
    ]
    from .coverage_run import list_coverage_shards

    shards = list_coverage_shards(settings.limits.coverage_shards)
    print(f"packages={json.dumps(packages)}")
    print(f"install={settings.install}")
    print(f"shards={json.dumps(shards)}")
    print(f"shard_count={len(shards)}")
    return 0


def _check(settings: Settings, options: argparse.Namespace) -> int:
    from .check import describe_failures, list_failures_under_mutmut

    packages = [settings.get_package(options.package)] if options.package else settings.packages
    has_failures = False
    for package in packages:
        failures = list_failures_under_mutmut(package, settings)
        print(describe_failures(package, failures), flush=True)
        has_failures = has_failures or bool(failures)
    return 1 if has_failures else 0


def _coverage(settings: Settings, options: argparse.Namespace) -> int:
    from .coverage_run import run_coverage

    exit_code = run_coverage(settings, Path(options.output), options.pytest_arguments)
    if exit_code == 1:
        print("Some tests fail without a mutant; the kill matrix leaves them out.", file=sys.stderr)
        return 0
    return exit_code


def _combine(settings: Settings, options: argparse.Namespace) -> int:
    from .coverage_combine import IncompleteShardsError, combine_coverage

    try:
        combine_coverage(Path(options.shards), Path(options.output), options.expect)
    except IncompleteShardsError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


def _mutate(settings: Settings, options: argparse.Namespace) -> int:
    from .coverage_map import CoverageMap
    from .files import COVERAGE_FILE, RUNS_FILE
    from .matrix import MatrixRun
    from .mutmut_runner import reset_results_of_removed_tests, run_mutmut
    from .package_export import Evidence, export_package
    from .records import read_run_records

    package, limits = settings.get_package(options.package), settings.limits
    coverage = Path(options.coverage)
    evidence = Evidence(
        coverage=CoverageMap(coverage / COVERAGE_FILE),
        runs={run.test: run for run in read_run_records(coverage / RUNS_FILE)},
    )
    reset_results_of_removed_tests(package, settings, evidence.runs.keys())
    finished = run_mutmut(package, settings, time.monotonic() + limits.mutmut_minutes * 60)
    if finished.exit_code != 0 and not finished.is_stopped:
        print(f"mutmut failed with exit code {finished.exit_code}", file=sys.stderr)
        return finished.exit_code
    deadline = time.monotonic() + limits.matrix_minutes * 60
    export_package(MatrixRun(package, settings, deadline), evidence, Path(options.output))
    return 0


def _report(settings: Settings, options: argparse.Namespace) -> int:
    from .report import Inputs, build_report

    inputs = Inputs(coverage=Path(options.coverage), packages=Path(options.packages))
    build_report(settings, inputs, Path(options.output))
    return 0


if __name__ == "__main__":
    sys.exit(main())
