"""Turn a published nightly's ``gh release view`` JSON into a Slack message.

    gh release view "$TAG" --json body,url,tagName,assets \\
        | python ci_scripts/nightly_slack_message.py > message.json

Prints ``{"text": ...}`` in Slack mrkdwn, for an incoming webhook.
"""

from __future__ import annotations

import json
import re
import sys
from typing import Any

from release_notes import installers

MAX_PULLS = 40

_PULL_LINE = re.compile(
    r"^\* (?P<title>.+) by @(?P<user>\S+) in (?P<url>\S+/pull/(?P<number>\d+))$"
)
_FULL_CHANGELOG = re.compile(r"\*\*Full Changelog\*\*: (?P<url>\S+)")


def main() -> int:
    release = json.load(sys.stdin)
    print(json.dumps({"text": build_message(release)}))
    return 0


def build_message(release: dict[str, Any]) -> str:
    body = release.get("body") or ""
    lines = [f"*Nightly <{release['url']}|{release['tagName']}>*"]

    pulls = [_bullet(match) for line in body.splitlines() if (match := _PULL_LINE.match(line))]
    lines += pulls[:MAX_PULLS]
    if len(pulls) > MAX_PULLS:
        lines.append(f"…and {len(pulls) - MAX_PULLS} more")
    if not pulls:
        lines.append("No pull requests since the previous nightly.")

    if changelog := _FULL_CHANGELOG.search(body):
        lines.append(f"<{changelog['url']}|Full changelog>")
    assets = {a["name"]: a["url"] for a in release.get("assets", [])}
    if downloads := installers(list(assets)):
        lines.append(
            "Download: " + " · ".join(f"<{assets[name]}|{label}>" for label, name in downloads)
        )
    wheel = next((a["url"] for a in release.get("assets", []) if a["name"].endswith(".whl")), None)
    if wheel:
        lines.append(f"Install: `uv tool install {wheel}`")
    return "\n".join(lines)


def _bullet(match: re.Match[str]) -> str:
    title = match["title"].replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return f"• <{match['url']}|#{match['number']}> {title} — {match['user']}"


if __name__ == "__main__":
    sys.exit(main())
