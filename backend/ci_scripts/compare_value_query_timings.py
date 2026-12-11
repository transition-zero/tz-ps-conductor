"""Compare one benchmark run with the three references the nightly keeps, and update the
rolling history.

Usage: ``uv run python ci_scripts/compare_value_query_timings.py --current timings.json
[--history history.json] [--release release.json] [--write-history PATH]
[--write-release PATH] [--report PATH] [--write-verdict PATH] [--write-runner PATH]``

``--run-id`` is the workflow run that measured ``--current``, so a re-run replaces its own
earlier attempt in the history rather than comparing with it. ``--current`` is what
``measure_value_queries.py`` wrote. ``--history`` is the artifact of
the last nightly and ``--release`` the artifact of the last release tag. A reference file
that is absent is not a failure. ``--report`` takes the Markdown report, which is also
printed. The design is
``docs/specs/2026-12-07-formula-query-correctness-and-benchmark-design.md``.

**``--write-verdict`` is not the exit code.** The file holds ``yes`` only for a measured
read at least ten times slower than a measured reference, which is what stops a release.
The exit code is 1 for that, for a reading the reference timed and this run refused, and
for a run that answered no case, each of which fails the benchmark leg and releases anyway.

``--write-runner`` and ``--write-shape`` take the machine key and the network the run
compares within, which the release leg reads to decide whether a tag it already measured
was measured on this machine and over this network.
"""

from __future__ import annotations

import argparse
import json
import statistics
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from enum import StrEnum
from pathlib import Path
from typing import Any

from value_query_readings import ANSWERED

HISTORY_ENTRIES = 30
"""How many nightly entries the history artifact keeps for one machine and network."""

COMPARISON_ENTRIES = 7
"""How many entries each end of the window takes a median over."""

WARN_RATIO = 2.0

FAIL_RATIO = 10.0

_READINGS = ("first", "repeat")


class Verdict(StrEnum):
    """What the report says about one comparison, and what the exit code and the verdict
    file read. ``FAIL`` is the only one the exit code fails on, and only the tenfold
    regression inside it stops a release."""

    FAIL = "fail"
    WARN = "warn"
    NO_REFERENCE = "no reference"
    NEWLY_ANSWERED = "newly answered"
    NOT_ANSWERED = "not answered"
    NOT_COMPARED = "not compared"
    OK = "ok"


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
    shape: str = ""
    """The network the run read, as its component counts and its snapshot count. A timing
    taken over another shape answers another question, so it is no reference: a fixture given
    more components or a longer time axis would otherwise read as a regression."""
    expressions: dict[str, str] = field(default_factory=dict)
    """The formula each case read. A case whose formula changes under the same id is a
    different workload, so an entry that holds another formula for it is no reference: the
    change would otherwise read as a regression and could stop a release."""
    workloads: dict[str, str] = field(default_factory=dict)
    """The request's shape for each case, which decides how much the formula reads. A case
    edited from a day to a year carries the same formula and is not comparable."""
    run_id: str = ""
    """The workflow run that measured this entry. A re-run of one night must neither
    compare with its own earlier attempt nor leave two entries in the window."""
    refused: dict[str, tuple[str, ...]] = field(default_factory=dict)
    """For each case, the readings that ran and were refused, which carry no time. They are
    kept apart from the readings that did not run at all, so a reading that stops being
    answered still fails."""
    tag: str = ""
    """The release tag this entry was measured on, which only the release artifact
    carries: the nightly reads it to tell whether a tag is already measured."""

    @classmethod
    def build_from_run(cls, run: dict[str, Any]) -> Entry:
        cases = run.get("cases", [])
        measured = {case["case_id"]: _read_case_readings(case) for case in cases}
        return cls(
            recorded_at=run.get("recorded_at", ""),
            revision=run.get("revision", "unknown"),
            runner=build_runner_name(run),
            shape=build_shape_name(run),
            seconds={case_id: held.seconds for case_id, held in measured.items() if held.seconds},
            expressions={
                case["case_id"]: case["expression"] for case in cases if case.get("expression")
            },
            workloads={case["case_id"]: case["workload"] for case in cases if case.get("workload")},
            refused={case_id: held.refused for case_id, held in measured.items() if held.refused},
        )

    @classmethod
    def parse(cls, held: dict[str, Any]) -> Entry:
        return cls(
            recorded_at=held.get("recorded_at", ""),
            revision=held.get("revision", "unknown"),
            runner=held.get("runner", "unknown"),
            shape=held.get("shape", "unknown"),
            seconds=held.get("seconds", {}),
            expressions=held.get("expressions", {}),
            workloads=held.get("workloads", {}),
            run_id=held.get("run_id", ""),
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
            "shape": self.shape,
            "seconds": self.seconds,
            "expressions": self.expressions,
            "workloads": self.workloads,
            "run_id": self.run_id,
            "refused": {case_id: list(readings) for case_id, readings in self.refused.items()},
            "tag": self.tag,
        }

    def list_case_ids(self) -> list[str]:
        return [*self.seconds, *self.refused]


@dataclass(frozen=True)
class _Reference:
    label: str
    seconds: float | None
    was_refused: bool
    """Whether every reference entry that made this reading was refused, so the reading
    became possible between then and now."""


@dataclass(frozen=True)
class _References:
    """The three references one reading is compared with: this runner's last week and last
    month, and the run taken on the last release tag."""

    newest: tuple[Entry, ...]
    oldest: tuple[Entry, ...]
    release: Entry | None

    def list_references(self, entry: Entry, case_id: str, reading: str) -> list[_Reference]:
        return [
            _Reference(
                "last week",
                _read_median(self.newest, case_id, reading),
                _holds_refusal(self.newest, case_id, reading),
            ),
            _Reference(
                "last month",
                _read_median(self.oldest, case_id, reading),
                _holds_refusal(self.oldest, case_id, reading),
            ),
            _Reference(
                _build_release_label(self.release),
                _read_release_seconds(entry, self.release, case_id, reading),
                _holds_release_refusal(entry, self.release, case_id, reading),
            ),
        ]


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
    def is_tenfold_regression(self) -> bool:
        """A measured read against a measured reference, and no other kind of fail. It is
        the one verdict that stops a release, so a refusal must not answer True."""
        ratio = self.ratio
        return ratio is not None and ratio >= FAIL_RATIO

    @property
    def verdict(self) -> Verdict:
        if self.measured_seconds is None:
            if not self.is_refused:
                # A case renamed or removed from the catalogue stays in the references for
                # up to thirty nights, so failing on it would fail every one of them.
                return Verdict.NOT_COMPARED
            # A reading the reference timed and this run refused is a regression, not a
            # missing reference: the comparison must fail rather than report nothing.
            return Verdict.FAIL if self.reference_seconds is not None else Verdict.NOT_ANSWERED
        ratio = self.ratio
        if ratio is None:
            # A reading the reference refused and this run answered became possible, which
            # is a change in what a user can ask for and not a missing reference. It cannot
            # fail: there is no earlier time to be slower than.
            return Verdict.NEWLY_ANSWERED if self.was_refused else Verdict.NO_REFERENCE
        if self.is_tenfold_regression:
            return Verdict.FAIL
        return Verdict.WARN if ratio >= WARN_RATIO else Verdict.OK


def build_runner_name(run: dict[str, Any]) -> str:
    """What a timing is only comparable within: the runner's class, its CPU architecture
    and its physical memory, and the DuckDB memory limit and thread count the read ran
    under.

    Never the runner's name, so one runner replaced by another of the same class still
    compares. The architecture alone does not say which machine ran the read, because every
    Apple Silicon Mac answers ``arm64``, so the physical memory stands in for the machine.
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
            # The repeat time is the median of the repeat reads, so a run of five repeats
            # and a reference of one compare two different statistics.
            f"repeats={settings.get('repeats', 'unknown')}",
        )
    )


def build_shape_name(run: dict[str, Any]) -> str:
    """The network a timing was taken over, as the one string two runs must share to be
    comparable."""
    shape = run.get("shape", {})
    counts = shape.get("components", {})
    held = [f"{name}={counts[name]}" for name in sorted(counts)]
    # The digest of the scripts that wrote the network, because a change to either writes
    # other numbers over the same counts, and a timing over those answers another question.
    fixture = f"fixture={shape.get('fixture', 'unknown')}"
    return "/".join([f"snapshots={shape.get('snapshots', 'unknown')}", *held, fixture])


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parse_arguments(argv)
    current = json.loads(Path(arguments.current).read_text())
    entry = replace(Entry.build_from_run(current), tag=arguments.tag, run_id=arguments.run_id)
    held = _read_history(arguments.history)
    history = _drop_this_run(held, entry)
    comparisons = list(_compare_everything(entry, history, _read_release(arguments.release)))
    _write_artifacts(arguments, entry, _build_history_to_write(entry, held, history))
    _write_report(arguments, entry, comparisons)
    _write_verdict(arguments, comparisons)
    return _decide_exit_code(entry, comparisons)


def _write_report(
    arguments: argparse.Namespace, entry: Entry, comparisons: Sequence[Comparison]
) -> None:
    report = _build_report(entry, comparisons)
    print(report)
    if arguments.report:
        Path(arguments.report).write_text(report)


def _write_verdict(arguments: argparse.Namespace, comparisons: Sequence[Comparison]) -> None:
    """A refusal and a run that proves nothing both write ``no``: only a measured read at
    least ten times slower than a measured reference stops a release (owner, 2026-12-08),
    and the exit code fails the leg for the rest."""
    if not arguments.write_verdict:
        return
    is_stop = any(held.is_tenfold_regression for held in comparisons)
    Path(arguments.write_verdict).write_text("yes\n" if is_stop else "no\n")


def _decide_exit_code(entry: Entry, comparisons: Sequence[Comparison]) -> int:
    if not entry.seconds:
        print("no case of this run was answered, so the run proves nothing")
        return 1
    return 1 if any(held.verdict is Verdict.FAIL for held in comparisons) else 0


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
    parser.add_argument("--run-id", default="", help="the workflow run that measured this run")
    parser.add_argument("--write-runner", default=None, help="where to write the machine key")
    parser.add_argument("--write-shape", default=None, help="where to write the network's shape")
    return parser.parse_args(argv)


def _read_case_readings(case: dict[str, Any]) -> _CaseReadings:
    """A refused read carries no time, so it answers no seconds under its reading. The
    reading goes under ``refused`` instead, because a reading that stops being answered
    must fail even where the case's other reading still answers."""
    seconds: dict[str, float] = {}
    refused: list[str] = []
    first = case.get("first")
    if first:
        if first.get("outcome") == ANSWERED:
            seconds["first"] = float(first["seconds"])
        else:
            refused.append("first")
    repeats = case.get("repeats", [])
    answered = [
        float(reading["seconds"]) for reading in repeats if reading.get("outcome") == ANSWERED
    ]
    if answered:
        seconds["repeat"] = statistics.median(answered)
    elif repeats:
        refused.append("repeat")
    return _CaseReadings(seconds, tuple(refused))


def _drop_this_run(history: list[Entry], entry: Entry) -> list[Entry]:
    """A re-run of one night reads the history its own earlier attempt uploaded, and keeps
    the run id of that attempt, so the entry it must replace is in the history it compares
    against."""
    return [held for held in history if not _is_the_same_run(held, entry)]


def _is_the_same_run(held: Entry, entry: Entry) -> bool:
    return bool(entry.run_id) and held.runner == entry.runner and held.run_id == entry.run_id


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
    comparable = [held for held in history if _is_one_subject(held, entry)]
    for case_id in _list_compared_case_ids(entry, comparable, release):
        references = _build_references(entry, comparable, release, case_id)
        for reading in _READINGS:
            yield from _compare_one_reading(entry, references, case_id, reading)


def _is_one_subject(held: Entry, entry: Entry) -> bool:
    return held.runner == entry.runner and held.shape == entry.shape


def _build_references(
    entry: Entry, comparable: Sequence[Entry], release: Entry | None, case_id: str
) -> _References:
    matching = [
        held
        for held in comparable
        if _is_one_workload(entry, held, case_id) and _holds_a_reading(held, case_id)
    ]
    # The two windows must not overlap: a history of fewer than 14 entries would otherwise
    # give both the same median, and the report would show a month-old reference that is
    # this week's. With too few entries the month has no reference, which it says.
    return _References(
        newest=tuple(matching[-COMPARISON_ENTRIES:]),
        oldest=tuple(matching[:-COMPARISON_ENTRIES][:COMPARISON_ENTRIES]),
        release=release,
    )


def _compare_one_reading(
    entry: Entry, references: _References, case_id: str, reading: str
) -> Iterator[Comparison]:
    is_refused = reading in entry.refused.get(case_id, ())
    measured = entry.seconds.get(case_id, {}).get(reading)
    listed = references.list_references(entry, case_id, reading)
    is_retired = measured is None and not is_refused
    if is_retired and all(held.seconds is None for held in listed):
        return
    for held in listed:
        yield Comparison(
            case_id, reading, held.label, held.seconds, measured, is_refused, held.was_refused
        )


def _holds_a_reading(held: Entry, case_id: str) -> bool:
    """Whether the entry read this case at all, timed or refused. A night that did not read
    it answers no median and tells no refusal, so a slot it took would be a slot the window
    reads as empty."""
    return case_id in held.seconds or case_id in held.refused


def _is_one_workload(entry: Entry, reference: Entry, case_id: str) -> bool:
    """Whether the reference read the same formula with the same request for this case. An
    entry that recorded neither, which every entry written before the two fields did, is
    taken as the same."""
    return _is_the_same_record(entry.expressions, reference.expressions, case_id) and (
        _is_the_same_record(entry.workloads, reference.workloads, case_id)
    )


def _is_the_same_record(mine: Mapping[str, str], theirs: Mapping[str, str], case_id: str) -> bool:
    held, other = mine.get(case_id), theirs.get(case_id)
    return held is None or other is None or held == other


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
    entry: Entry, release: Entry | None, case_id: str, reading: str
) -> float | None:
    if release is None or not _is_one_subject(release, entry):
        return None
    if not _is_one_workload(entry, release, case_id):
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


def _holds_release_refusal(entry: Entry, release: Entry | None, case_id: str, reading: str) -> bool:
    if release is None or not _is_one_subject(release, entry):
        return False
    if not _is_one_workload(entry, release, case_id):
        return False
    return _holds_refusal([release], case_id, reading)


def _write_artifacts(arguments: argparse.Namespace, entry: Entry, entries: list[Entry]) -> None:
    if arguments.write_history:
        Path(arguments.write_history).write_text(
            json.dumps({"entries": [held.build_document() for held in entries]}, indent=2)
        )
    if arguments.write_runner:
        Path(arguments.write_runner).write_text(entry.runner)
    if arguments.write_shape:
        Path(arguments.write_shape).write_text(entry.shape)
    if arguments.write_release:
        # A reference holding no timing is not a reference, and writing one would make the
        # nightly take the tag as measured and never measure it again.
        if entry.seconds:
            Path(arguments.write_release).write_text(json.dumps(entry.build_document(), indent=2))
        else:
            print("no case was answered, so no release reference was written")


def _build_history_to_write(entry: Entry, held: list[Entry], history: list[Entry]) -> list[Entry]:
    """A night that answered nothing writes back the history it read. Joining it would take
    a slot of the window the medians read, and thirty such nights would evict every timed
    entry of that machine and network. It writes ``held``, the history with its own earlier
    attempt still in it, because replacing a timed attempt with nothing loses that timing.
    """
    return _build_next_history(entry, history) if entry.seconds else held


def _build_next_history(entry: Entry, history: list[Entry]) -> list[Entry]:
    """Today's entry joins the entries of its own machine and network, and every such key
    keeps its newest thirty, so a run on one machine never drops the history of another and a
    key nothing answers to holds thirty entries rather than one for every night it ever
    ran."""
    by_subject: dict[tuple[str, str], list[Entry]] = {}
    for held in [*history, entry]:
        by_subject.setdefault((held.runner, held.shape), []).append(held)
    return [held for kept in by_subject.values() for held in kept[-HISTORY_ENTRIES:]]


def _build_report(entry: Entry, comparisons: Sequence[Comparison]) -> str:
    lines = [
        f"## Formula query timings on {entry.runner}",
        "",
        f"over {entry.shape or 'a network this run did not report'}",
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
        verdict: sum(1 for held in comparisons if held.verdict is verdict) for verdict in Verdict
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
