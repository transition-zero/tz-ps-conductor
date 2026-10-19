from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "nightly_release.py"
_HEAD = "a" * 40
_OTHER = "b" * 40


def _run(
    lines: list[str], *, base: str = "0.1.0", date: str = "20261001", dry_run: bool = False
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(_SCRIPT), "--base", base, "--head", _HEAD, "--date", date]
        + (["--dry-run"] if dry_run else []),
        input="".join(f"{line}\n" for line in lines),
        capture_output=True,
        text=True,
        check=False,
    )


def _plan(tags: dict[str, str], *, base: str = "0.1.0", date: str = "20261001") -> dict[str, str]:
    completed = _run(
        [f"{commit}\trefs/tags/{tag}" for tag, commit in tags.items()], base=base, date=date
    )
    assert completed.returncode == 0, completed.stderr
    return dict(line.split("=", 1) for line in completed.stdout.splitlines())


def _nightlies(count: int, *, commit: str = _OTHER) -> dict[str, str]:
    return {f"v0.1.0-nightly.202609{day:02d}": commit for day in range(1, count + 1)}


def test_the_nightly_is_the_newest_release_with_the_date_as_a_local_version() -> None:
    plan = _plan({"v0.1.0": _OTHER}, base="0.1.0", date="20261001")

    assert plan["version"] == "0.1.0+nightly.20261001"
    assert plan["tag"] == "v0.1.0-nightly.20261001"
    assert plan["skip"] == "false"


def test_a_head_that_moved_since_the_newest_nightly_is_built() -> None:
    plan = _plan({"v0.1.0-nightly.20260930": _OTHER, "v0.1.0-nightly.20260929": _HEAD})

    assert plan["skip"] == "false"


def test_a_head_the_newest_nightly_already_points_at_builds_and_prunes_nothing() -> None:
    tags = _nightlies(9) | {"v0.1.0-nightly.20260930": _HEAD}

    plan = _plan(tags)

    assert plan["skip"] == "true"
    assert plan["prune"] == ""


def test_the_newest_nightly_is_chosen_by_date_not_by_text() -> None:
    tags = {"v0.2.0-nightly.20260901": _HEAD, "v0.1.0-nightly.20260930": _OTHER}

    assert _plan(tags, base="0.2.0")["skip"] == "false"


@pytest.mark.parametrize("existing", [0, 6, 7, 8, 12])
def test_pruning_keeps_exactly_the_newest_seven_nightlies(existing: int) -> None:
    tags = _nightlies(existing)

    plan = _plan(tags)
    pruned = plan["prune"].split()
    kept = (set(tags) | {plan["tag"]}) - set(pruned)

    assert len(kept) == min(existing + 1, 7)
    assert plan["tag"] in kept
    assert sorted(pruned) == sorted(tags)[: len(pruned)]


def test_a_plain_release_is_never_pruned() -> None:
    releases = {f"v0.{minor}.0": _OTHER for minor in range(1, 12)}

    plan = _plan(releases | _nightlies(10))

    assert plan["prune"].split()
    assert not set(plan["prune"].split()) & set(releases)


def test_an_annotated_tag_is_read_at_the_commit_it_points_to() -> None:
    lines = [
        f"{'c' * 40}\trefs/tags/v0.1.0-nightly.20260930",
        f"{_HEAD}\trefs/tags/v0.1.0-nightly.20260930^{{}}",
    ]

    completed = _run(lines)

    assert "skip=true" in completed.stdout.splitlines()


@pytest.mark.parametrize("tag", ["v0.1.0-nightly.20261001", "v0.0.0-nightly.20261001"])
def test_a_second_nightly_on_one_date_is_refused(tag: str) -> None:
    completed = _run([f"{_OTHER}\trefs/tags/{tag}"], date="20261001")

    assert completed.returncode != 0
    assert tag in completed.stderr


def test_a_dry_run_on_a_date_that_already_has_a_nightly_is_built() -> None:
    completed = _run([f"{_OTHER}\trefs/tags/v0.1.0-nightly.20261001"], dry_run=True)

    assert completed.returncode == 0, completed.stderr
    assert "skip=false" in completed.stdout.splitlines()


def test_the_previous_nightly_is_the_newest_one_before_the_date() -> None:
    tags = {"v0.1.0-nightly.20260928": _OTHER, "v0.1.0-nightly.20260930": _OTHER}

    plan = _plan(tags, date="20261001")

    assert plan["previous"] == "v0.1.0-nightly.20260930"


def test_the_first_nightly_has_no_previous_one() -> None:
    plan = _plan({"v0.1.0": _OTHER})

    assert plan["previous"] == ""
