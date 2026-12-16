"""Decide whether a scheduled workflow's run is worth a Slack message, and write it.

    python3 ci_scripts/ci_alert.py --workflow "Nightly release" --run-url "$RUN_URL" \\
        --needs "$NEEDS_JSON" --previous failure < issues.json

``--needs`` is ``toJSON(needs)`` of the alerting job. ``--previous`` is the conclusion of
the last real run of the workflow before this one, empty when there is none. stdin is
``gh issue list --json number,url,state`` of the tracking label, newest first.

Prints ``{"text": ...}`` for an incoming webhook, or nothing when the run is not worth a
message: it passed after a pass, it was cancelled, or it skipped. A failure names each job
in ``--needs`` that failed.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from typing import Any


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--workflow", required=True)
    parser.add_argument("--run-url", required=True)
    parser.add_argument("--needs", required=True, type=json.loads)
    parser.add_argument("--previous", default="")
    parser.add_argument("--skipped", action="store_true", help="the run had nothing to do")
    args = parser.parse_args(argv)
    text = build_message(
        args.workflow,
        args.run_url,
        args.needs,
        args.previous,
        json.load(sys.stdin),
        skipped=args.skipped,
    )
    if text:
        print(json.dumps({"text": text}))
    return 0


def build_message(
    workflow: str,
    run_url: str,
    needs: dict[str, Any],
    previous: str,
    issues: list[dict[str, Any]],
    *,
    skipped: bool = False,
) -> str | None:
    results = {job["result"] for job in needs.values()}
    if skipped or "cancelled" in results:
        return None
    if "failure" in results:
        verdict, emoji = "failed", ":x:"
        issue = next((i for i in issues if i["state"].upper() == "OPEN"), None)
    elif previous == "failure":
        verdict, emoji = "recovered", ":white_check_mark:"
        issue = issues[0] if issues else None
    else:
        return None
    line = f"{emoji} *{workflow}* {verdict}: <{run_url}|run>"
    if issue:
        line += f" · <{issue['url']}|#{issue['number']}>"
    failed = sorted(name for name, job in needs.items() if job["result"] == "failure")
    if failed:
        line += f" · failed: {', '.join(failed)}"
    return line


if __name__ == "__main__":
    sys.exit(main())
