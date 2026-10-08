import argparse
import fnmatch
import json
import sys
from dataclasses import dataclass
from pathlib import Path

from suites import list_suites, suite_of

MAXIMUM_KEPT_TESTS = 5
DEFAULT_REPO_ROOT = Path(__file__).resolve().parents[3]


@dataclass(frozen=True)
class Test:
    id: str
    run: str
    level: int
    lines: frozenset[str]
    is_in_suite: bool
    is_blocked: bool
    is_deleted_elsewhere: bool

    @property
    def is_deletable(self) -> bool:
        return self.is_in_suite and not self.is_blocked


@dataclass(frozen=True)
class Pair:
    deleted: Test
    kept: list[Test]


@dataclass(frozen=True)
class Context:
    suite: str
    suites: list[str]
    rejected: set[str]
    deleted: set[str]
    patterns: list[str]


def main() -> None:
    arguments = parse_arguments()
    linesets = json.loads(arguments.linesets.read_text())
    context = Context(
        suite=arguments.suite,
        suites=list_suites(arguments.repo),
        rejected=set(read_entries(arguments.rejected)),
        deleted=set(read_entries(arguments.deleted)),
        patterns=read_entries(arguments.excluded),
    )
    pairs = find_pairs(build_tests(linesets, context))
    print(json.dumps(pairs[: arguments.limit]))


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--linesets", type=Path, required=True)
    parser.add_argument("--suite", required=True)
    parser.add_argument("--rejected", type=Path)
    parser.add_argument("--deleted", type=Path)
    parser.add_argument("--excluded", type=Path)
    parser.add_argument("--repo", type=Path, default=DEFAULT_REPO_ROOT)
    parser.add_argument("--limit", type=parse_limit)
    return parser.parse_args()


def parse_limit(text: str) -> int:
    limit = int(text)
    if limit < 0:
        raise argparse.ArgumentTypeError(f"{text} is negative")
    return limit


def read_entries(path: Path | None) -> list[str]:
    if path is None:
        return []
    lines = (line.strip() for line in path.read_text().splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def build_tests(linesets: dict[str, dict], context: Context) -> list[Test]:
    return [
        build_test(test_id, entry, context)
        for test_id, entry in sorted(linesets.items())
        if entry["lines"] and not entry["failed"]
    ]


def build_test(test_id: str, entry: dict, context: Context) -> Test:
    return Test(
        id=test_id,
        run=entry["run"],
        level=entry["level"],
        lines=frozenset(map(sys.intern, entry["lines"])),
        is_in_suite=suite_of(entry["file"], context.suites) == context.suite,
        is_blocked=test_id in context.rejected
        or is_excluded(entry["file"], context.patterns),
        is_deleted_elsewhere=test_id in context.deleted,
    )


def is_excluded(test_file: str, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatch(test_file, pattern) for pattern in patterns)


def find_pairs(tests: list[Test]) -> list[dict]:
    pairs = [
        Pair(deleted, list_kept_tests(deleted, tests))
        for deleted in tests
        if deleted.is_deletable
    ]
    found = [pair for pair in pairs if pair.kept]
    found.sort(key=lambda pair: (pair.kept[0].level, pair.deleted.id))
    return [describe_pair(pair) for pair in found]


def list_kept_tests(deleted: Test, tests: list[Test]) -> list[Test]:
    fits = [test for test in tests if can_keep(test, deleted)]
    fits.sort(key=lambda test: (test.level, len(test.lines), test.id))
    return fits[:MAXIMUM_KEPT_TESTS]


def describe_pair(pair: Pair) -> dict:
    kept = [
        {"id": test.id, "run": test.run, "tie": is_tie(test, pair.deleted)}
        for test in pair.kept
    ]
    return {"deleted": pair.deleted.id, "run": pair.deleted.run, "kept": kept}


def can_keep(kept: Test, deleted: Test) -> bool:
    if kept.id == deleted.id or kept.is_deleted_elsewhere:
        return False
    if kept.level > deleted.level:
        return False
    if not deleted.lines <= kept.lines:
        return False
    return not is_tie(kept, deleted) or is_deleted_in_tie(deleted, kept)


def is_tie(first: Test, second: Test) -> bool:
    return first.lines == second.lines and first.level == second.level


def is_deleted_in_tie(test: Test, peer: Test) -> bool:
    if test.is_blocked:
        return False
    return test.id > peer.id or peer.is_blocked


if __name__ == "__main__":
    main()
