"""Compare one benchmark run with the three references the nightly keeps, and update the
rolling history.

Usage: ``uv run python ci_scripts/compare_value_query_timings.py --current timings.json
[--history history.json] [--release release.json] [--write-history PATH]
[--write-release PATH] [--report PATH] [--write-verdict PATH]``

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

**``--write-verdict`` is not the exit code.** It holds ``yes`` only where a comparison
failed, which is the one outcome that stops the nightly release. The exit code is also 1
where the run proves nothing at all, which fails the benchmark leg and releases anyway, so
a caller that stops a release reads the file and never the status.

**A reading a reference timed and this run refused fails.** A comparison that only read
this run's answered readings would pass a run that answered nothing at all. The refusal is
recorded for each reading, not for the case, so a case whose first read still answers and
whose repeat reads all refuse fails too. A run with no answered reading, and a run that
makes no comparison, each fail for the same reason. A case this run did not run, because
the catalogue no longer holds it, is reported as not compared and fails nothing: a
reference keeps it for up to thirty nights after the rename.
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field, replace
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
class _CaseReadings:
    seconds: dict[str, float]
    refused: tuple[str, ...]


@dataclass(frozen=True)
class Entry:
    """One nightly's measurement of every case, as the history artifact holds it."""

    recorded_at: str
    revision: str
    runner: str
    seconds: dict[str, dict[str, float]]
    refused: dict[str, tuple[str, ...]] = field(default_factory=dict)
    """For each case, the readings that ran and were refused, which carry no time. They are
    kept apart from the readings that did not run at all, so a reading that stops being
    answered still fails."""
    tag: str = ""
    """The release tag this entry was measured on, which only the release artifact
    carries: the nightly reads it to tell whether a tag is already measured."""

    @classmethod
    def build_from_run(cls, run: dict[str, Any]) -> Entry:
        measured = {case["case_id"]: _read_case_readings(case) for case in run.get("cases", [])}
        return cls(
            recorded_at=run.get("recorded_at", ""),
            revision=run.get("revision", "unknown"),
            runner=build_runner_name(run),
            seconds={case_id: held.seconds for case_id, held in measured.items() if held.seconds},
            refused={case_id: held.refused for case_id, held in measured.items() if held.refused},
        )

    @classmethod
    def parse(cls, held: dict[str, Any]) -> Entry:
        return cls(
            recorded_at=held.get("recorded_at", ""),
            revision=held.get("revision", "unknown"),
            runner=held.get("runner", "unknown"),
            seconds=held.get("seconds", {}),
            refused={
                case_id: tuple(readings) for case_id, readings in held.get("refused", {}).items()
            },
            tag=held.get("tag", ""),
        )

    def build_document(self) -> dict[str, Any]:
        return {
            "recorded_at": self.recorded_at,
            "revision": self.revision,
            "runner": self.runner,
            "seconds": self.seconds,
            "refused": {case_id: list(readings) for case_id, readings in self.refused.items()},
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
    is_refused: bool = False
    """Whether this run made this reading of the case and the read was refused. A reading
    this run did not make at all is not a refusal."""
    was_refused: bool = False
    """Whether every reference that made this reading was refused, so this reading became
    possible between then and now."""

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
            if not self.is_refused:
                # A case renamed or removed from the catalogue stays in the references for
                # up to thirty nights, so failing on it would fail every one of them.
                return "not compared"
            # A reading the reference timed and this run refused is a regression, not a
            # missing reference: the comparison must fail rather than report nothing.
            return "fail" if self.reference_seconds is not None else "not answered"
        ratio = self.ratio
        if ratio is None:
            # A reading the reference refused and this run answered became possible, which
            # is a change in what a user can ask for and not a missing reference. It cannot
            # fail: there is no earlier time to be slower than.
            return "newly answered" if self.was_refused else "no reference"
        if ratio >= FAIL_RATIO:
            return "fail"
        return "warn" if ratio >= WARN_RATIO else "ok"


def build_runner_name(run: dict[str, Any]) -> str:
    """What a timing is only comparable within: the runner's class, its CPU architecture
    and its physical memory, and the DuckDB memory limit and thread count the read ran
    under.

    Never the runner's name, so one runner replaced by another of the same class still
    compares. The architecture alone does not say which machine ran the read, because every
    Apple Silicon Mac answers ``arm64``, so the physical memory stands in for the machine:
    two Macs of different generations and the same core count would otherwise compare, and
    a step change between them would read as a regression.
    """
    runner = run.get("runner", {})
    settings = run.get("settings", {})
    return "/".join(
        (
            str(runner.get("class", "unknown")),
            str(runner.get("machine", "unknown")),
            f"ram={runner.get('memory_bytes', 'unknown')}",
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
    is_stop = any(held.verdict == "fail" for held in comparisons)
    if arguments.write_verdict:
        Path(arguments.write_verdict).write_text("yes\n" if is_stop else "no\n")
    if not entry.seconds:
        print("no case of this run was answered, so the run proves nothing")
        return 1
    if not comparisons:
        print("no comparison was made, so the run proves nothing")
        return 1
    return 1 if is_stop else 0


def _parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current", required=True, help="the run to compare")
    parser.add_argument("--history", default=None, help="the history artifact, if any")
    parser.add_argument("--release", default=None, help="the release artifact, if any")
    parser.add_argument("--write-history", default=None, help="where to write the new history")
    parser.add_argument("--write-release", default=None, help="where to write a release run")
    parser.add_argument("--report", default=None, help="where to write the Markdown report")
    parser.add_argument("--write-verdict", default=None, help="where to write yes or no for a stop")
    parser.add_argument("--tag", default="", help="the release tag the run was measured on")
    return parser.parse_args(argv)


def _read_case_readings(case: dict[str, Any]) -> _CaseReadings:
    """A refused read carries no time, so it answers no seconds under its reading. The
    reading goes under ``refused`` instead, because a reading that stops being answered
    must fail even where the case's other reading still answers."""
    seconds: dict[str, float] = {}
    refused: list[str] = []
    first = case.get("first")
    if first:
        if first.get("outcome") == "answered":
            seconds["first"] = float(first["seconds"])
        else:
            refused.append("first")
    repeats = case.get("repeats", [])
    answered = [
        float(reading["seconds"]) for reading in repeats if reading.get("outcome") == "answered"
    ]
    if answered:
        seconds["repeat"] = statistics.median(answered)
    elif repeats:
        refused.append("repeat")
    return _CaseReadings(seconds, tuple(refused))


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
    # The two windows must not overlap: a history of fewer than 14 entries would otherwise
    # give both the same median, and the report would show a month-old reference that is
    # this week's. With too few entries the month has no reference, which it says.
    oldest = comparable[:-COMPARISON_ENTRIES][:COMPARISON_ENTRIES]
    for case_id in _list_compared_case_ids(entry, comparable, release):
        refused = entry.refused.get(case_id, ())
        for reading in _READINGS:
            is_refused = reading in refused
            measured = entry.seconds.get(case_id, {}).get(reading)
            references = (
                (
                    "last week",
                    _read_median(newest, case_id, reading),
                    _holds_refusal(newest, case_id, reading),
                ),
                (
                    "last month",
                    _read_median(oldest, case_id, reading),
                    _holds_refusal(oldest, case_id, reading),
                ),
                (
                    _build_release_label(release),
                    _read_release_seconds(release, entry.runner, case_id, reading),
                    _holds_release_refusal(release, entry.runner, case_id, reading),
                ),
            )
            is_retired = measured is None and not is_refused
            if is_retired and all(seconds is None for _, seconds, _ in references):
                continue
            for reference, seconds, refused_before in references:
                yield Comparison(
                    case_id, reading, reference, seconds, measured, is_refused, refused_before
                )


def _list_compared_case_ids(
    entry: Entry, comparable: Sequence[Entry], release: Entry | None
) -> list[str]:
    """Every case this run ran and every case a comparable reference holds. A case only the
    reference holds must stay in: dropping it is how a case that stops being answered
    passes the nightly. It is reported, and it fails only where this run refused it."""
    case_ids = set(entry.list_case_ids())
    for held in comparable:
        case_ids.update(held.seconds)
    if release is not None and release.runner == entry.runner:
        case_ids.update(release.seconds)
    return sorted(case_ids)


def _build_release_label(release: Entry | None) -> str:
    """The artifact holds the last tag that was measured, which is an earlier release than
    today's until the night after a tag is cut, so the row names the tag it compared."""
    if release is None or not release.tag:
        return "last release"
    return f"release {release.tag}"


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


def _holds_refusal(entries: Sequence[Entry], case_id: str, reading: str) -> bool:
    """Whether every comparable entry that made this reading was refused. It tells a
    reading that became possible from one no reference ever timed, which look alike once
    the reference carries no seconds."""
    made = [
        entry
        for entry in entries
        if reading in entry.refused.get(case_id, ())
        or (case_id in entry.seconds and reading in entry.seconds[case_id])
    ]
    return bool(made) and all(reading in entry.refused.get(case_id, ()) for entry in made)


def _holds_release_refusal(release: Entry | None, runner: str, case_id: str, reading: str) -> bool:
    if release is None or release.runner != runner:
        return False
    return _holds_refusal([release], case_id, reading)


def _write_artifacts(arguments: argparse.Namespace, entry: Entry, history: list[Entry]) -> None:
    if arguments.write_history:
        kept = _build_next_history(entry, history)
        Path(arguments.write_history).write_text(
            json.dumps({"entries": [held.build_document() for held in kept]}, indent=2)
        )
    if arguments.write_release:
        # A reference holding no timing is not a reference, and writing one would make the
        # nightly take the tag as measured and never measure it again.
        if entry.seconds:
            Path(arguments.write_release).write_text(json.dumps(entry.build_document(), indent=2))
        else:
            print("no case was answered, so no release reference was written")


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
    # Every comparison, not the ones that need attention: a reader watching for creep needs
    # the ratio of a case that is still inside the warning threshold.
    lines.extend(_build_row(held) for held in comparisons)
    if not comparisons:
        lines.append("| | | | | | | no comparison was made |")
    return "\n".join(lines)


def _build_counts(comparisons: Sequence[Comparison]) -> str:
    counts = {
        verdict: sum(1 for held in comparisons if held.verdict == verdict)
        for verdict in (
            "fail",
            "warn",
            "no reference",
            "newly answered",
            "not answered",
            "not compared",
            "ok",
        )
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
