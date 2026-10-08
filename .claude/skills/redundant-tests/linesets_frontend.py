import argparse
import json
from dataclasses import dataclass
from pathlib import Path

FRONTEND = "frontend"
COVERAGE_FILE = "coverage-final.json"
ROUTER_MARKER = "renderWithRouter"
FEATURES = "src/features/"
TEST_SUPPORT = "src/test/"
TEST_SUFFIXES = (".test.ts", ".test.tsx")
ROUTER_LEVEL = 1
FEATURE_LEVEL = 2
OTHER_LEVEL = 3
GLOBAL_BASELINE = "global"
RUNS_HELP = f"""\
One subdirectory for each run. It holds coverage-final.json, a file exit with the
exit code of the run, and a file target. A target <file>:<line> is the run of one
test. A target <file> with no line is the baseline of that file: a run of the file
that runs no test. The target {GLOBAL_BASELINE} is the global baseline: a run of one
empty test, which runs the hooks of the setup files. The lines of the baseline of a
file do not count for the tests of that file. The lines of the global baseline do
not count for any test.
"""


@dataclass
class Run:
    target: str
    is_failed: bool
    lines: set[str]


def main() -> None:
    arguments = parse_arguments()
    root = arguments.frontend_root.resolve()
    names = read_names(arguments.list, root)
    runs = [read_run(directory, root) for directory in arguments.runs.iterdir()]
    entries = build_entries(runs, names, root)
    arguments.out.write_text(json.dumps(entries, sort_keys=True))


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", type=Path, required=True)
    parser.add_argument("--runs", type=Path, required=True, help=RUNS_HELP)
    parser.add_argument("--frontend-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    return parser.parse_args()


def read_names(listing: Path, root: Path) -> dict[str, str]:
    names: dict[str, str] = {}
    for test in json.loads(listing.read_text()):
        target = f"{relative_path(test['file'], root)}:{test['location']['line']}"
        names.setdefault(target, test["name"])
    return names


def relative_path(path: str, root: Path) -> str:
    return Path(path).resolve().relative_to(root).as_posix()


def read_run(directory: Path, root: Path) -> Run:
    coverage = json.loads((directory / COVERAGE_FILE).read_text())
    return Run(
        target=(directory / "target").read_text().strip(),
        is_failed=int((directory / "exit").read_text()) != 0,
        lines=label_coverage(coverage, root),
    )


def label_coverage(coverage: dict[str, dict], root: Path) -> set[str]:
    lines: set[str] = set()
    for key, counts in coverage.items():
        path = relative_path(key, root)
        if is_production(path):
            lines |= label_counts(f"{FRONTEND}/{path}", counts)
    return lines


def is_production(path: str) -> bool:
    return not path.endswith(TEST_SUFFIXES) and not path.startswith(TEST_SUPPORT)


def label_counts(label: str, counts: dict) -> set[str]:
    return label_statements(label, counts) | label_branches(label, counts)


def label_statements(label: str, counts: dict) -> set[str]:
    return {
        f"{label}:s{statement['start']['line']}:{statement['start']['column']}"
        for key, statement in counts["statementMap"].items()
        if counts["s"][key] > 0
    }


def label_branches(label: str, counts: dict) -> set[str]:
    return {
        f"{label}:b{locate_branch(counts, branch)}.{index}"
        for branch, paths in counts["b"].items()
        for index, count in enumerate(paths)
        if count > 0
    }


def locate_branch(counts: dict, branch: str) -> str:
    start = counts["branchMap"][branch]["loc"]["start"]
    return f"{start['line']}:{start['column']}"


def is_baseline(run: Run) -> bool:
    return ":" not in run.target


def build_entries(runs: list[Run], names: dict[str, str], root: Path) -> dict:
    baselines = {run.target: run.lines for run in runs if is_baseline(run)}
    entries: dict[str, dict] = {}
    for run in runs:
        if not is_baseline(run):
            test_file = file_of(run)
            baseline = baselines[test_file] | baselines[GLOBAL_BASELINE]
            entry = build_entry(run, test_file, baseline, root)
            add_entry(entries, f"{FRONTEND}/{test_file}::{names[run.target]}", entry)
    return entries


def file_of(run: Run) -> str:
    return run.target.rpartition(":")[0]


def build_entry(run: Run, test_file: str, baseline: set[str], root: Path) -> dict:
    return {
        "file": f"{FRONTEND}/{test_file}",
        "run": run.target,
        "level": find_level(root, test_file),
        "failed": run.is_failed,
        "lines": sorted(run.lines - baseline),
    }


def add_entry(entries: dict[str, dict], test_id: str, entry: dict) -> None:
    if test_id in entries:
        first, second = sorted([entries[test_id]["run"], entry["run"]])
        raise SystemExit(f"Two tests have the ID {test_id}, at {first} and {second}")
    entries[test_id] = entry


def find_level(root: Path, test_file: str) -> int:
    if ROUTER_MARKER in (root / test_file).read_text():
        return ROUTER_LEVEL
    return FEATURE_LEVEL if test_file.startswith(FEATURES) else OTHER_LEVEL


if __name__ == "__main__":
    main()
