"""Plan the change to a backend CI tracking issue, as files in a plan folder.

    python3 ci_scripts/nightly_tests_issue.py issues.json plan --sha "$GITHUB_SHA" \\
        --run-url "$RUN_URL" --mac online --leg Linux=success --leg Windows=failure

`--kind main` plans the issue for a push to main instead of the nightly's, under its own
marker, with jobs for legs and no Mac.

``issues.json`` is ``gh issue list --json number,body`` of the open issues under the
label. The plan folder gets ``action`` (``none``, ``create``, ``edit`` or ``close``) and,
as the action needs them, ``number``, ``body.md`` and ``comment.md``.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

# The marker is how the workflow knows its own issue: a person's issue under the same
# label never carries it, so it is never edited or closed.
MARKER = "<!-- nightly-tests:tracking -->"
MAIN_MARKER = "<!-- main-tests:tracking -->"

_RESULTS = {
    "success": "passed",
    "failure": "failed",
    "cancelled": "cancelled",
    "skipped": "not run",
}
_MAC_REASONS = {
    "offline": "not run: the self-hosted Mac was offline",
    "unchecked": "not run: whether the self-hosted Mac was online could not be checked",
}


@dataclass(frozen=True)
class IssuePlan:
    action: str
    number: int | None = None
    body: str | None = None
    comment: str | None = None


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("issues", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--run-url", required=True)
    parser.add_argument("--kind", default="nightly", choices=["nightly", "main"])
    parser.add_argument("--mac", default="online", choices=["online", *_MAC_REASONS])
    parser.add_argument(
        "--leg", action="append", required=True, type=_parse_leg, help="PLATFORM=RESULT"
    )
    parser.add_argument(
        "--leg-the-release-does-not-wait-on",
        action="append",
        default=[],
        metavar="PLATFORM",
        help="A leg whose failure leaves tonight's release to go out",
    )
    args = parser.parse_args(argv)
    plan = build_issue_plan(
        json.loads(args.issues.read_text(encoding="utf-8")),
        dict(args.leg),
        args.mac,
        sha=args.sha,
        run_url=args.run_url,
        kind=args.kind,
        legs_the_release_does_not_wait_on=args.leg_the_release_does_not_wait_on,
    )
    _write_plan(plan, args.plan)
    return 0


def build_issue_plan(
    open_issues: list[dict[str, object]],
    results: dict[str, str],
    mac: str,
    *,
    sha: str,
    run_url: str,
    kind: str = "nightly",
    legs_the_release_does_not_wait_on: Sequence[str] = (),
) -> IssuePlan:
    marker = MAIN_MARKER if kind == "main" else MARKER
    tracked = next((issue for issue in open_issues if marker in str(issue["body"])), None)
    number = int(str(tracked["number"])) if tracked else None
    shown = {name: _describe(name, result, mac) for name, result in results.items()}
    failing = [name for name, text in shown.items() if text != "passed"]
    if not failing:
        if number is None:
            return IssuePlan("none")
        passed = (
            f"The backend CI on main passes again at {sha}"
            if kind == "main"
            else f"The nightly backend tests of {sha} pass on every platform"
        )
        return IssuePlan("close", number, comment=f"{passed}: {run_url}")

    rows = "\n".join(f"| {name} | {text} |" for name, text in shown.items())
    failed, column = (
        (f"The backend CI on main did not pass at {sha}", "Job")
        if kind == "main"
        else (
            _describe_a_failing_night(sha, failing, legs_the_release_does_not_wait_on),
            "Platform",
        )
    )
    body = f"{failed}: {run_url}\n\n| {column} | Result |\n| --- | --- |\n{rows}\n\n{marker}\n"
    if number is None:
        return IssuePlan("create", body=body)
    comment = f"Still not passing on {', '.join(failing)} at {sha}: {run_url}"
    return IssuePlan("edit", number, body=body, comment=comment)


def _describe(name: str, result: str, mac: str) -> str:
    if name == "macOS" and mac in _MAC_REASONS:
        return _MAC_REASONS[mac]
    return _RESULTS[result]


# A leg the release waits on holds the night's release back; a leg of its own does not,
# and a reader told otherwise looks for a blocker that is not there. The sentence says
# which kind of leg failed and never that a nightly was published, because the publishing
# jobs are not among the legs this script is given.
def _describe_a_failing_night(
    sha: str, failing: Sequence[str], does_not_wait_on: Sequence[str]
) -> str:
    opening = f"The nightly backend tests of {sha} did not pass"
    if any(name not in does_not_wait_on for name in failing):
        return f"{opening} on every platform, so no nightly was released"
    return f"{opening}, and only a leg the release does not wait on failed"


def _parse_leg(text: str) -> tuple[str, str]:
    name, separator, result = text.partition("=")
    if not separator or result not in _RESULTS:
        raise argparse.ArgumentTypeError(f"expected PLATFORM=RESULT, got {text!r}")
    return name, result


def _write_plan(plan: IssuePlan, folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "action").write_text(plan.action, encoding="utf-8")
    if plan.number is not None:
        (folder / "number").write_text(str(plan.number), encoding="utf-8")
    if plan.body is not None:
        (folder / "body.md").write_text(plan.body, encoding="utf-8")
    if plan.comment is not None:
        (folder / "comment.md").write_text(plan.comment, encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
