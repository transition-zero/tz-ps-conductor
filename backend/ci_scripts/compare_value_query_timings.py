"""Compare one benchmark run with the three references the nightly keeps, and update the
rolling history.

Usage: ``uv run python ci_scripts/compare_value_query_timings.py --current timings.json
[--history history.json] [--release release.json] [--write-history PATH]
[--write-release PATH] [--report PATH]``

``--current`` is what ``measure_value_queries.py`` wrote. ``--history`` is the artifact of
the last nightly, holding up to 30 entries for each runner; ``--release`` is the artifact
holding the run taken on the last release tag. A reference file that is absent is not a
failure: the first nightly has neither, and the report says so.

The three comparisons:

- the median of the newest 7 history entries, which catches a step regression;
- the median of the oldest 7 of the 30, about a month back, which catches a creep;
- the run taken on the last release tag, which does not move between releases, so no creep
  escapes it however slow.

**A reference is only comparable on a comparable runner.** An entry of another runner class,
another machine, another DuckDB memory limit or another thread count is left out, and a case
with no entry left warns rather than failing: a hosted runner's timing compared with a
self-hosted one's would fail the nightly for the machine it ran on.

The thresholds: each comparison warns at a ratio of 2 or more and fails at 10 or more. The
exit code is 1 when any comparison fails, so the nightly fails with it.

**A case a reference timed and this run did not answer fails.** A refusal and a case that
was not run both carry no time, so a comparison that only read this run's cases would pass
a run that answers nothing at all. A run with no answered case, and a run that makes no
comparison, each fail for the same reason.
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

HISTORY_ENTRIES = 30
"""How many nightly entries the history artifact keeps for one runner."""

COMPARISON_ENTRIES = 7
"""How many entries each end of the window takes a median over."""

WARN_RATIO = 2.0

FAIL_RATIO = 10.0

_READINGS = ("first", "repeat")


@dataclass(frozen=True)
class Entry:
    """One nightly's measurement of every case, as the history artifact holds it."""

    recorded_at: str
    revision: str
    runner: str
    seconds: dict[str, dict[str, float]]
    refused: tuple[str, ...] = ()
    """The cases that ran and were refused, which carry no time. They are kept apart from
    the cases that did not run at all, so a case that stops being answered still fails."""
    tag: str = ""
    """The release tag this entry was measured on, which only the release artifact
    carries: the nightly reads it to tell whether a tag is already measured."""

    @classmethod
    def build_from_run(cls, run: dict[str, Any]) -> Entry:
        measured = {case["case_id"]: _read_case_seconds(case) for case in run.get("cases", [])}
        return cls(
            recorded_at=run.get("recorded_at", ""),
            revision=run.get("revision", "unknown"),
            runner=build_runner_name(run),
            seconds={case_id: held for case_id, held in measured.items() if held},
            refused=tuple(case_id for case_id, held in measured.items() if not held),
        )

    @classmethod
    def parse(cls, held: dict[str, Any]) -> Entry:
        return cls(
            recorded_at=held.get("recorded_at", ""),
            revision=held.get("revision", "unknown"),
            runner=held.get("runner", "unknown"),
            seconds=held.get("seconds", {}),
            refused=tuple(held.get("refused", ())),
            tag=held.get("tag", ""),
        )

    def build_document(self) -> dict[str, Any]:
        return {
            "recorded_at": self.recorded_at,
            "revision": self.revision,
            "runner": self.runner,
            "seconds": self.seconds,
            "refused": list(self.refused),
            "tag": self.tag,
        }

    def list_case_ids(self) -> list[str]:
        return [*self.seconds, *self.refused]


@dataclass(frozen=True)
class Comparison:
    case_id: str
    reading: str
    reference: str
    reference_seconds: float | None
    measured_seconds: float | None

    @property
    def ratio(self) -> float | None:
        if self.measured_seconds is None:
            return None
        if self.reference_seconds is None or self.reference_seconds <= 0.0:
            return None
        return self.measured_seconds / self.reference_seconds

    @property
    def verdict(self) -> str:
        if self.measured_seconds is None:
            # A case the reference timed and tonight did not answer is a regression, not a
            # missing reference: the comparison must fail rather than report nothing.
            return "fail" if self.reference_seconds is not None else "not answered"
        ratio = self.ratio
        if ratio is None:
            return "no reference"
        if ratio >= FAIL_RATIO:
            return "fail"
        return "warn" if ratio >= WARN_RATIO else "ok"


def build_runner_name(run: dict[str, Any]) -> str:
    """What a timing is only comparable within: the runner's class and machine, and the
    DuckDB memory limit and thread count the read ran under.

    Never the runner's name, so one runner replaced by another of the same class still
    compares. The two DuckDB settings belong here because each changes how the same read
    runs: a limit raised in the config, or a machine of another core count, would otherwise
    compare two different reads and fail the nightly for it.
    """
    runner = run.get("runner", {})
    settings = run.get("settings", {})
    return "/".join(
        (
            str(runner.get("class", "unknown")),
            str(runner.get("machine", "unknown")),
            f"memory={settings.get('duckdb_memory_limit_bytes', 'unknown')}",
            f"threads={settings.get('duckdb_threads', 'unknown')}",
        )
    )


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parse_arguments(argv)
    current = json.loads(Path(arguments.current).read_text())
    entry = replace(Entry.build_from_run(current), tag=arguments.tag)
    history = _read_history(arguments.history)
    comparisons = list(_compare_everything(entry, history, _read_release(arguments.release)))
    _write_artifacts(arguments, entry, history)
    report = _build_report(entry, comparisons)
    print(report)
    if arguments.report:
        Path(arguments.report).write_text(report)
    if not entry.seconds:
        print("no case of this run was answered, so the run proves nothing")
        return 1
    if not comparisons:
        print("no comparison was made, so the run proves nothing")
        return 1
    return 1 if any(held.verdict == "fail" for held in comparisons) else 0


def _parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current", required=True, help="the run to compare")
    parser.add_argument("--history", default=None, help="the history artifact, if any")
    parser.add_argument("--release", default=None, help="the release artifact, if any")
    parser.add_argument("--write-history", default=None, help="where to write the new history")
    parser.add_argument("--write-release", default=None, help="where to write a release run")
    parser.add_argument("--report", default=None, help="where to write the Markdown report")
    parser.add_argument("--tag", default="", help="the release tag the run was measured on")
    return parser.parse_args(argv)


def _read_case_seconds(case: dict[str, Any]) -> dict[str, float]:
    """A refused read carries no time, so it answers no seconds. The caller keeps the case
    id under ``refused``, because a case that stops being answered must fail."""
    first = case.get("first", {})
    if first.get("outcome") != "answered":
        return {}
    held = {"first": float(first["seconds"])}
    repeats = [
        float(reading["seconds"])
        for reading in case.get("repeats", [])
        if reading.get("outcome") == "answered"
    ]
    if repeats:
        held["repeat"] = statistics.median(repeats)
    return held


def _read_history(path: str | None) -> list[Entry]:
    if path is None or not Path(path).exists():
        return []
    held = json.loads(Path(path).read_text())
    return [Entry.parse(entry) for entry in held.get("entries", [])]


def _read_release(path: str | None) -> Entry | None:
    if path is None or not Path(path).exists():
        return None
    held = json.loads(Path(path).read_text())
    return Entry.parse(held) if "seconds" in held else Entry.build_from_run(held)


def _compare_everything(
    entry: Entry, history: list[Entry], release: Entry | None
) -> Iterator[Comparison]:
    comparable = [held for held in history if held.runner == entry.runner]
    newest = comparable[-COMPARISON_ENTRIES:]
    oldest = comparable[:COMPARISON_ENTRIES]
    for case_id in _list_compared_case_ids(entry, comparable, release):
        for reading in _READINGS:
            measured = entry.seconds.get(case_id, {}).get(reading)
            references = (
                ("last week", _read_median(newest, case_id, reading)),
                ("last month", _read_median(oldest, case_id, reading)),
                ("last release", _read_release_seconds(release, entry.runner, case_id, reading)),
            )
            if measured is None and all(seconds is None for _, seconds in references):
                continue
            for reference, seconds in references:
                yield Comparison(case_id, reading, reference, seconds, measured)


def _list_compared_case_ids(
    entry: Entry, comparable: Sequence[Entry], release: Entry | None
) -> list[str]:
    """Every case tonight ran and every case a comparable reference holds. A case only the
    reference holds must stay in: dropping it is how a case that stops being answered, or
    stops being run at all, passes the nightly."""
    case_ids = set(entry.list_case_ids())
    for held in comparable:
        case_ids.update(held.seconds)
    if release is not None and release.runner == entry.runner:
        case_ids.update(release.seconds)
    return sorted(case_ids)


def _read_median(entries: Sequence[Entry], case_id: str, reading: str) -> float | None:
    held = [
        entry.seconds[case_id][reading]
        for entry in entries
        if case_id in entry.seconds and reading in entry.seconds[case_id]
    ]
    return statistics.median(held) if held else None


def _read_release_seconds(
    release: Entry | None, runner: str, case_id: str, reading: str
) -> float | None:
    if release is None or release.runner != runner:
        return None
    return release.seconds.get(case_id, {}).get(reading)


def _write_artifacts(arguments: argparse.Namespace, entry: Entry, history: list[Entry]) -> None:
    if arguments.write_history:
        kept = _build_next_history(entry, history)
        Path(arguments.write_history).write_text(
            json.dumps({"entries": [held.build_document() for held in kept]}, indent=2)
        )
    if arguments.write_release:
        Path(arguments.write_release).write_text(json.dumps(entry.build_document(), indent=2))


def _build_next_history(entry: Entry, history: list[Entry]) -> list[Entry]:
    """Today's entry is appended and the oldest of this runner is dropped. Another
    runner's entries are kept as they are, so a run on one machine never drops the
    history of another."""
    others = [held for held in history if held.runner != entry.runner]
    mine = [held for held in history if held.runner == entry.runner]
    return others + [*mine, entry][-HISTORY_ENTRIES:]


def _build_report(entry: Entry, comparisons: Sequence[Comparison]) -> str:
    lines = [
        f"## Formula query timings on {entry.runner}",
        "",
        f"revision `{entry.revision}`, recorded {entry.recorded_at or 'unknown'}",
        "",
        _build_counts(comparisons),
        "",
        "| case | read | reference | reference time | measured | ratio | verdict |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    lines.extend(_build_row(held) for held in comparisons if held.verdict != "ok")
    if comparisons and all(held.verdict == "ok" for held in comparisons):
        lines.append("| | | | | | | every comparison within the threshold |")
    if not comparisons:
        lines.append("| | | | | | | no comparison was made |")
    return "\n".join(lines)


def _build_counts(comparisons: Sequence[Comparison]) -> str:
    counts = {
        verdict: sum(1 for held in comparisons if held.verdict == verdict)
        for verdict in ("fail", "warn", "no reference", "not answered", "ok")
    }
    return ", ".join(f"{verdict}: {count}" for verdict, count in counts.items())


def _build_row(comparison: Comparison) -> str:
    ratio = comparison.ratio
    cells = (
        comparison.case_id,
        comparison.reading,
        comparison.reference,
        "-" if comparison.reference_seconds is None else f"{comparison.reference_seconds:.3f}s",
        "-" if comparison.measured_seconds is None else f"{comparison.measured_seconds:.3f}s",
        "-" if ratio is None else f"{ratio:.2f}x",
        comparison.verdict,
    )
    return f"| {' | '.join(cells)} |"


if __name__ == "__main__":
    raise SystemExit(main())
