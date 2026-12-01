from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path


class CoverageMap:
    """Which lines ran, and which tests ran each, read from coverage.py's data file one
    source file at a time: the whole map with test contexts outgrows a runner's memory.

    A line is a statement's first line, the only line coverage.py records. A file is an
    absolute path with its links resolved, as coverage.py stores it."""

    def __init__(self, data_file: Path) -> None:
        from coverage import CoverageData

        self._data = CoverageData(basename=str(data_file))
        self._data.read()
        self._tests_by_line: dict[Path, dict[int, frozenset[str]]] = {}
        self._executed_by_file: dict[Path, frozenset[int]] = {}

    def is_executed(self, file: Path, lines: Iterable[int]) -> bool:
        return any(line in self._read_executed_lines(file) for line in lines)

    def _read_executed_lines(self, file: Path) -> frozenset[int]:
        """Once for each file, not once for each mutant: the export asks this of every
        mutant of the package, and the biggest package has over 30,000 of them."""
        if file not in self._executed_by_file:
            self._executed_by_file[file] = frozenset(self._data.lines(str(file)) or ())
        return self._executed_by_file[file]

    def list_tests_running(self, file: Path, lines: Iterable[int]) -> set[str]:
        tests_by_line = self._read_tests_by_line(file)
        return {test for line in lines for test in tests_by_line.get(line, ())}

    def _read_tests_by_line(self, file: Path) -> dict[int, frozenset[str]]:
        if file not in self._tests_by_line:
            contexts_by_line = self._data.contexts_by_lineno(str(file))
            self._tests_by_line[file] = {
                line: frozenset(_parse_test(context) for context in contexts if context)
                for line, contexts in contexts_by_line.items()
            }
        return self._tests_by_line[file]


def _parse_test(context: str) -> str:
    """``--cov-context=test`` names a context ``<node id>|<phase>``."""
    return context.rpartition("|")[0] or context
