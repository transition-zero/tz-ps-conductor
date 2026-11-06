from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from tz_ps_testing.paths import BACKEND

_ROOT = BACKEND.parent

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="the steps are bash scripts that only run on ubuntu-latest"
)
_FAILED = json.dumps({"build": {"result": "failure"}})
_RELEASE = json.dumps({"body": "notes", "url": "https://x/r", "tagName": "t", "assets": []})


def _alert_script() -> str:
    action = yaml.safe_load((_ROOT / ".github/actions/ci-alert/action.yml").read_text("utf-8"))
    return str(action["runs"]["steps"][0]["run"])


def _announce_script() -> str:
    workflow = yaml.safe_load((_ROOT / ".github/workflows/nightly-release.yml").read_text("utf-8"))
    steps = workflow["jobs"]["announce"]["steps"]
    return str(next(s for s in steps if s.get("name") == "Post the release notes to Slack")["run"])


_SCRIPTS = {"alert": _alert_script, "announce": _announce_script}


def _post(kind: str, webhook: str, tmp_path: Path) -> tuple[list[str] | None, str]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    called = tmp_path / "curl-args"
    (bin_dir / "curl").write_text(f'#!/bin/sh\nprintf \'%s\\000\' "$@" > "{called}"\n')
    (bin_dir / "gh").write_text(f"#!/bin/sh\ncat <<'JSON'\n{_RELEASE}\nJSON\n")
    for tool in bin_dir.iterdir():
        tool.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "RUNNER_TEMP": str(tmp_path),
        "SLACK_WEBHOOK_URL": webhook,
        "WORKFLOW": "Nightly release",
        "FILE": "nightly-release.yml",
        "NEEDS": _FAILED,
        "RUN_URL": "https://github.com/acme/repo/actions/runs/7",
        "RUN_ID": "7",
        "GH_REPO": "acme/repo",
        "TAG": "t",
    }
    completed = subprocess.run(
        ["bash", "-eo", "pipefail", "-c", _SCRIPTS[kind]()],
        cwd=_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    args = called.read_bytes().decode().split("\0")[:-1] if called.exists() else None
    return args, completed.stdout + completed.stderr


@pytest.mark.parametrize("kind", ["alert", "announce"])
@pytest.mark.parametrize("pasted", [" {} ", "{}\n", "\n{}\r\n", "\t{}"])
def test_a_webhook_pasted_with_stray_whitespace_is_posted_to_the_trimmed_url(
    kind: str, pasted: str, tmp_path: Path
) -> None:
    # Arrange
    url = "https://hooks.slack.com/services/T0/B0/xyz"

    # Act
    args, _ = _post(kind, pasted.format(url), tmp_path)

    # Assert
    assert args is not None
    assert args[-1] == url


@pytest.mark.parametrize("kind", ["alert", "announce"])
@pytest.mark.parametrize("webhook", ["", " \t\r\n "])
def test_an_unset_or_blank_webhook_posts_nothing_and_does_not_fail(
    kind: str, webhook: str, tmp_path: Path
) -> None:
    # Act
    args, output = _post(kind, webhook, tmp_path)

    # Assert
    assert args is None
    assert "::notice::" in output
