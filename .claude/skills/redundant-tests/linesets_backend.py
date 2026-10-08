import argparse
import json
import re
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

BACKEND = "backend"
APP_TESTS = "tests/"
SCENARIO_LEVEL = 1
APP_LEVEL = 2
LIB_LEVEL = 3
FAILURE_LINE = re.compile(r"^(?:FAILED|ERROR) (\S*?::[^\[\s]*)")
CONTEXTS_QUERY = "SELECT context FROM context WHERE context != ''"
# Only the test body counts: an autouse fixture runs the same setup lines for each test.
ARCS_QUERY = """
    SELECT context.context, file.id, file.path, arc.fromno, arc.tono
    FROM arc
    JOIN context ON context.id = arc.context_id
    JOIN file ON file.id = arc.file_id
    WHERE context.context LIKE '%|run'
"""

Arc = tuple[int, int, int]


@dataclass
class Coverage:
    arcs: dict[str, set[Arc]]
    paths: dict[int, str]


def main() -> None:
    arguments = parse_arguments()
    coverage = read_coverage(arguments.coverage)
    failed = read_failed_nodes(arguments.failures)
    scenarios = json.loads(arguments.bdd_map.read_text())
    entries = build_entries(coverage, failed, scenarios)
    labels = label_files(coverage.paths, arguments.backend_root)
    arguments.out.write_text(
        json.dumps(finish_entries(entries, labels), sort_keys=True)
    )


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--coverage", type=Path, required=True)
    parser.add_argument("--bdd-map", type=Path, required=True)
    parser.add_argument("--failures", type=Path, required=True)
    parser.add_argument("--backend-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    return parser.parse_args()


def read_coverage(database: Path) -> Coverage:
    uri = f"{database.resolve().as_uri()}?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as connection:
        nodes = {parse_node_id(row[0]) for row in connection.execute(CONTEXTS_QUERY)}
        coverage = Coverage(arcs={node_id: set() for node_id in nodes}, paths={})
        for context, file_id, path, start, end in connection.execute(ARCS_QUERY):
            coverage.arcs[parse_node_id(context)].add((file_id, start, end))
            coverage.paths[file_id] = path
    return coverage


def parse_node_id(context: str) -> str:
    return strip_parameters(context.rpartition("|")[0])


def strip_parameters(node_id: str) -> str:
    return node_id.partition("[")[0]


def label_files(paths: dict[int, str], backend_root: Path) -> dict[int, str]:
    root = backend_root.resolve()
    return {
        file_id: f"{BACKEND}/{Path(path).relative_to(root).as_posix()}"
        for file_id, path in paths.items()
    }


def read_failed_nodes(failures: Path) -> set[str]:
    matches = (FAILURE_LINE.match(line) for line in failures.read_text().splitlines())
    return {match.group(1) for match in matches if match}


def build_entries(
    coverage: Coverage, failed: set[str], scenarios: dict[str, dict]
) -> dict[str, dict]:
    entries: dict[str, dict] = {}
    for node_id in coverage.arcs.keys() | failed:
        test_id, description = describe_node(node_id, scenarios)
        entry = entries.setdefault(
            test_id, {**description, "failed": False, "arcs": set()}
        )
        entry["arcs"] |= coverage.arcs.get(node_id, set())
        entry["failed"] |= node_id in failed
    return entries


def describe_node(node_id: str, scenarios: dict[str, dict]) -> tuple[str, dict]:
    scenario = scenarios.get(node_id)
    if scenario is not None:
        test_id = f"{scenario['feature']}::{scenario['scenario']}"
        return test_id, {
            "file": scenario["feature"],
            "run": node_id,
            "level": SCENARIO_LEVEL,
        }
    test_file = f"{BACKEND}/{node_id.partition('::')[0]}"
    level = APP_LEVEL if node_id.startswith(APP_TESTS) else LIB_LEVEL
    return f"{BACKEND}/{node_id}", {"file": test_file, "run": node_id, "level": level}


def finish_entries(entries: dict[str, dict], labels: dict[int, str]) -> dict[str, dict]:
    texts: dict[Arc, str] = {}
    for entry in entries.values():
        entry["lines"] = sorted(
            label_arc(arc, labels, texts) for arc in entry.pop("arcs")
        )
    return entries


def label_arc(arc: Arc, labels: dict[int, str], texts: dict[Arc, str]) -> str:
    if arc not in texts:
        file_id, start, end = arc
        texts[arc] = f"{labels[file_id]}:{start}>{end}"
    return texts[arc]


if __name__ == "__main__":
    main()
