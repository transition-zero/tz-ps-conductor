from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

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


def _downloads_script() -> str:
    workflow = yaml.safe_load(
        (_ROOT / ".github/workflows/release-downloads.yml").read_text("utf-8")
    )
    steps = workflow["jobs"]["post"]["steps"]
    return str(
        next(s for s in steps if s.get("name") == "Post the download counts to Slack")["run"]
    )


_SCRIPTS = {"alert": _alert_script, "announce": _announce_script, "downloads": _downloads_script}
_GH_REPLIES = {"downloads": "[[]]"}


_GH_DOWN = "#!/bin/sh\necho 'gh: Server Error (HTTP 502)' >&2\nexit 1\n"
_PASSED = json.dumps({"build": {"result": "success"}})
_ISSUES = '[{"number": 12, "url": "https://github.com/acme/repo/issues/12", "state": "CLOSED"}]'
_WEBHOOK = "https://hooks.slack.com/services/T0/B0/xyz"


def _gh_answering(runs: str, jobs: str) -> str:
    """A gh that answers each lookup as gh's --jq would have shaped it; `fail` fails it,
    and `fail-once:<reply>` fails its first call and then answers `<reply>`."""

    def answer(reply: str, name: str) -> str:
        if reply == "fail":
            return "echo 'gh: Server Error (HTTP 502)' >&2; exit 1"
        if reply.startswith("fail-once:"):
            mark = f'"$RUNNER_TEMP/{name}-failed"'
            then = reply.removeprefix("fail-once:")
            return (
                f"if [ ! -e {mark} ]; then touch {mark}; echo 'gh: Server Error (HTTP 502)' >&2;"
                f" exit 1; fi; echo '{then}'"
            )
        return f"echo '{reply}'"

    return (
        "#!/bin/sh\n"
        'case "$*" in\n'
        f"  *workflows*) {answer(runs, 'runs')} ;;\n"
        f"  */jobs*) {answer(jobs, 'jobs')} ;;\n"
        f"  *'issue list'*) echo '{_ISSUES}' ;;\n"
        "esac\n"
    )


_LOOKED_UP = {"LABEL": "nightly-tests", "REAL_JOB": "tracking-issue"}


def _post(
    kind: str,
    webhook: str,
    tmp_path: Path,
    gh: str | None = None,
    extra_env: dict[str, str] | None = None,
) -> tuple[list[str] | None, str]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    called = tmp_path / "curl-args"
    (bin_dir / "curl").write_text(f'#!/bin/sh\nprintf \'%s\\000\' "$@" > "{called}"\n')
    reply = _GH_REPLIES.get(kind, _RELEASE)
    (bin_dir / "gh").write_text(gh or f"#!/bin/sh\ncat <<'JSON'\n{reply}\nJSON\n")
    (bin_dir / "sleep").write_text("#!/bin/sh\n")
    (bin_dir / "jq").write_text("#!/bin/sh\n")
    (bin_dir / "timeout").write_text(
        '#!/bin/sh\nwhile [ $# -gt 0 ] && [ "$1" != gh ]; do shift; done\n'
        '[ $# -gt 0 ] || exit 127\nexec "$@"\n'
    )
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
        **(extra_env or {}),
    }
    completed = subprocess.run(
        ["bash", "-eo", "pipefail", "-c", _SCRIPTS[kind]()],
        cwd=_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )
    args = called.read_bytes().decode().split("\0")[:-1] if called.exists() else None
    return args, completed.stdout + completed.stderr


@pytest.mark.parametrize("kind", ["alert", "announce", "downloads"])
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


@pytest.mark.parametrize("kind", ["alert", "announce", "downloads"])
@pytest.mark.parametrize("webhook", ["", " \t\r\n "])
def test_an_unset_or_blank_webhook_posts_nothing_and_does_not_fail(
    kind: str, webhook: str, tmp_path: Path
) -> None:
    # Act
    args, output = _post(kind, webhook, tmp_path)

    # Assert
    assert args is None
    assert "::notice::" in output


def test_a_failed_run_is_posted_when_every_github_api_call_fails(tmp_path: Path) -> None:
    # Act
    args, output = _post("alert", _WEBHOOK, tmp_path, gh=_GH_DOWN, extra_env=_LOOKED_UP)

    # Assert
    assert args is not None
    assert args[-1] == _WEBHOOK
    message = json.loads((tmp_path / "alert.json").read_text("utf-8"))
    assert message["text"].startswith(":x: *Nightly release* failed")
    assert "::warning::" in output


def test_a_lookup_that_fails_once_is_retried(tmp_path: Path) -> None:
    # Arrange
    gh = _gh_answering(runs="fail-once:41 failure", jobs="fail")

    # Act
    args, _ = _post("alert", _WEBHOOK, tmp_path, gh=gh, extra_env={**_LOOKED_UP, "NEEDS": _PASSED})

    # Assert
    assert args is not None
    message = json.loads((tmp_path / "alert.json").read_text("utf-8"))
    assert message["text"].startswith(":white_check_mark: *Nightly release* recovered")
    assert "#12" in message["text"]


def test_a_failed_run_is_posted_when_reading_an_earlier_runs_jobs_fails(
    tmp_path: Path,
) -> None:
    # Arrange
    gh = _gh_answering(runs="41 success", jobs="fail")

    # Act
    args, output = _post("alert", _WEBHOOK, tmp_path, gh=gh, extra_env=_LOOKED_UP)

    # Assert
    assert args is not None
    message = json.loads((tmp_path / "alert.json").read_text("utf-8"))
    assert message["text"].startswith(":x: *Nightly release* failed")
    assert "Reading the jobs of run 41 failed or ran out of time" in output


def test_a_failed_run_is_posted_without_lookups_once_their_time_is_spent(
    tmp_path: Path,
) -> None:
    # Arrange
    called = tmp_path / "gh-called"
    gh = f'#!/bin/sh\ntouch "{called}"\necho "41 failure"\n'

    # Act
    args, output = _post(
        "alert", _WEBHOOK, tmp_path, gh=gh, extra_env={**_LOOKED_UP, "SECONDS": "500"}
    )

    # Assert
    assert args is not None
    message = json.loads((tmp_path / "alert.json").read_text("utf-8"))
    assert message["text"].startswith(":x: *Nightly release* failed")
    assert not called.exists()
    assert "Listing the earlier runs of Nightly release failed or ran out of time" in output
