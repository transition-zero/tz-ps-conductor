import argparse
import fnmatch
import json
from dataclasses import dataclass
from pathlib import Path

from suites import list_suites, suite_of

MAXIMUM_KEPT_TESTS = 5
DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class Test:
    id: str
    file: str
    run: str
    level: int
    lines: frozenset[str]
    is_in_suite: bool
    is_deletable: bool


def main() -> None:
    arguments = parse_arguments()
    suites = list_suites(arguments.repo)
    linesets = json.loads(arguments.linesets.read_text())
    rejected = read_entries(arguments.rejected)
    patterns = read_entries(arguments.excluded)
    tests = build_tests(linesets, arguments.suite, suites, rejected, patterns)
    print(json.dumps(find_pairs(tests)))


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--linesets", type=Path, required=True)
    parser.add_argument("--suite", required=True)
    parser.add_argument("--rejected", type=Path)
    parser.add_argument("--excluded", type=Path)
    parser.add_argument("--repo", type=Path, default=DEFAULT_REPO_ROOT)
    return parser.parse_args()


def read_entries(path: Path | None) -> list[str]:
    if path is None:
        return []
    lines = (line.strip() for line in path.read_text().splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def build_tests(
    linesets: dict[str, dict],
    suite: str,
    suites: list[str],
    rejected: list[str],
    patterns: list[str],
) -> list[Test]:
    tests = []
    for test_id, entry in sorted(linesets.items()):
        if entry["failed"] or not entry["lines"]:
            continue
        is_in_suite = suite_of(entry["file"], suites) == suite
        is_blocked = test_id in rejected or is_excluded(entry["file"], patterns)
        tests.append(
            Test(
                id=test_id,
                file=entry["file"],
                run=entry["run"],
                level=entry["level"],
                lines=frozenset(entry["lines"]),
                is_in_suite=is_in_suite,
                is_deletable=is_in_suite and not is_blocked,
            )
        )
    return tests


def is_excluded(test_file: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(test_file, pattern) for pattern in patterns)


def find_pairs(tests: list[Test]) -> list[dict]:
    pairs = []
    for deleted in tests:
        if not deleted.is_deletable:
            continue
        kept = list_kept_tests(deleted, tests)
        if kept:
            pairs.append({"deleted": deleted.id, "run": deleted.run, "kept": kept})
    return sorted(pairs, key=lambda pair: pair["deleted"])


def list_kept_tests(deleted: Test, tests: list[Test]) -> list[dict]:
    fits = [test for test in tests if can_keep(test, deleted)]
    fits.sort(key=lambda test: (test.level, len(test.lines), test.id))
    return [
        {"id": test.id, "run": test.run, "tie": is_tie(test, deleted)}
        for test in fits[:MAXIMUM_KEPT_TESTS]
    ]


def can_keep(kept: Test, deleted: Test) -> bool:
    if kept.id == deleted.id or kept.level > deleted.level:
        return False
    if not deleted.lines <= kept.lines:
        return False
    return not (is_tie(kept, deleted) and is_deleted_instead(kept, deleted))


def is_tie(kept: Test, deleted: Test) -> bool:
    return kept.lines == deleted.lines and kept.level == deleted.level


def is_deleted_instead(kept: Test, deleted: Test) -> bool:
    return kept.is_deletable and kept.id > deleted.id


if __name__ == "__main__":
    main()
