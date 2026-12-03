from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "ci_scripts" / "trufflehog.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="trufflehog.sh is a bash script, run on Linux and macOS"
)

# Stands in for curl fetching TruffleHog's install script: fails the first FAKE_FAILURES
# fetches, then prints an installer that puts a fake trufflehog in the `-b` directory.
# The fake records each scan's arguments in FAKE_SCANS.
_FAKE_CURL = f"""#!{sys.executable}
import os, sys
from pathlib import Path
count = Path(os.environ["FAKE_FETCHES"])
fetched = int(count.read_text()) + 1 if count.exists() else 1
count.write_text(str(fetched))
if fetched <= int(os.environ["FAKE_FAILURES"]):
    sys.exit(22)
print('mkdir -p "$2"')
print('printf "#!/bin/sh\\\\necho \\\\"\\\\$@\\\\" >> {{scans}}\\\\n" > "$2/trufflehog"'
      .replace("{{scans}}", os.environ["FAKE_SCANS"]))
print('chmod +x "$2/trufflehog"')
"""


class _ScriptRun(NamedTuple):
    returncode: int
    stderr: str
    fetches: int
    scans: list[str]


def _run_script(tmp_path: Path, failures: int) -> _ScriptRun:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _write_executable(bin_dir / "curl", _FAKE_CURL)
    # Without this each retry would wait its whole pause.
    _write_executable(bin_dir / "sleep", "#!/bin/sh\n")
    scanned = tmp_path / "staged.txt"
    scanned.write_text("nothing secret\n", encoding="utf-8")
    fetches = tmp_path / "fetches"
    scans = tmp_path / "scans"
    process = subprocess.run(
        [str(_SCRIPT), str(scanned)],
        env={
            "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
            # The cache must start empty, so the script installs.
            "XDG_CACHE_HOME": str(tmp_path / "cache"),
            "FAKE_FAILURES": str(failures),
            "FAKE_FETCHES": str(fetches),
            "FAKE_SCANS": str(scans),
        },
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=60,
    )
    return _ScriptRun(
        process.returncode,
        process.stderr,
        int(fetches.read_text()) if fetches.exists() else 0,
        scans.read_text(encoding="utf-8").splitlines() if scans.exists() else [],
    )


def _write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def test_a_failed_install_is_tried_again_and_the_scan_runs(tmp_path: Path) -> None:
    # Arrange
    failures = 2

    # Act
    run = _run_script(tmp_path, failures)

    # Assert
    assert run.returncode == 0, run.stderr
    assert run.fetches == 3
    assert len(run.scans) == 1
    assert "staged.txt" in run.scans[0]


def test_an_install_that_fails_three_times_fails_the_hook_without_a_scan(
    tmp_path: Path,
) -> None:
    # Arrange
    failures = 3

    # Act
    run = _run_script(tmp_path, failures)

    # Assert
    assert run.returncode == 1
    assert run.fetches == 3
    assert run.scans == []
    assert "could not be installed after 3 attempts" in run.stderr


def test_the_hook_pins_the_same_trufflehog_version_as_ci() -> None:
    script = _SCRIPT.read_text(encoding="utf-8")
    workflow = (REPOSITORY / ".github" / "workflows" / "secret-scan.yml").read_text(
        encoding="utf-8"
    )

    [hook] = re.findall(r'^TRUFFLEHOG_VERSION="\$\{TRUFFLEHOG_VERSION:-(.+)\}"$', script, re.M)
    [ci] = re.findall(r"uses: trufflesecurity/trufflehog@[0-9a-f]{40} # v(\S+)$", workflow, re.M)

    assert hook == ci
