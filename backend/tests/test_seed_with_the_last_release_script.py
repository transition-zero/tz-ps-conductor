from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_testing.paths import REPOSITORY

from tests.support.waits import TIMEOUT_SECONDS
from tests.test_reading_the_last_release_data import _seed

_SCRIPT = REPOSITORY / "scripts" / "seed-with-the-last-release.sh"
_CONFIG = "TZ_PS_CONDUCTOR_CONFIG"
_WHEEL = "tz_ps_conductor-9.9.9-py3-none-any.whl"
# The folder the wheel, the virtualenv and the kept release sit in for the repository the
# checkout points at, which is the default.
_CHECKOUT = "this-checkout"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32",
    reason="seed-with-the-last-release.sh is a bash script, run on Linux and macOS",
)

# Stands in for gh: answers the tag in FAKE_TAG, nothing when it is empty, and writes an
# empty wheel named FAKE_WHEEL where a download would put one. With FAKE_RELEASES it runs
# the script's own jq program over that release list instead, so the choice is tested,
# once for each page of FAKE_PAGE_SIZE releases, as `gh api --paginate --jq` does.
_FAKE_GH = f"""#!{sys.executable}
import json, os, pathlib, subprocess, sys
arguments = sys.argv[1:]
with open(os.environ["FAKE_CALLS"], "a", encoding="utf-8") as calls:
    calls.write(json.dumps(["gh", *arguments]) + "\\n")
if arguments[:1] == ["api"]:
    refusal = os.environ.get("FAKE_GH_API_EXIT")
    if refusal:
        sys.exit(int(refusal))
    if os.environ.get("FAKE_GH_API_PARTIAL"):
        print("newest\t2026-01-01T00:00:00Z\tv0.0.1")
        sys.exit(1)
    releases = os.environ.get("FAKE_RELEASES")
    if releases is None:
        tag = os.environ.get("FAKE_TAG", "")
        if tag:
            print("newest\\t2026-01-01T00:00:00Z\\t" + tag)
    else:
        program = arguments[arguments.index("--jq") + 1]
        jq = os.environ["FAKE_JQ"]
        listed = json.loads(releases)
        size = int(os.environ.get("FAKE_PAGE_SIZE", "100"))
        for start in range(0, max(len(listed), 1), size):
            page = json.dumps(listed[start : start + size])
            status = subprocess.run([jq, "-r", program], input=page, text=True).returncode
            if status:
                sys.exit(status)
if arguments[:2] == ["release", "download"]:
    directory = pathlib.Path(arguments[arguments.index("--dir") + 1])
    directory.mkdir(parents=True, exist_ok=True)
    wheel = directory / os.environ["FAKE_WHEEL"]
    requires = os.environ.get("FAKE_REQUIRES_PYTHON", "")
    if not requires:
        wheel.write_bytes(b"")
    else:
        import zipfile
        with zipfile.ZipFile(wheel, "w") as archive:
            archive.writestr(
                "tz_ps_conductor-9.9.9.dist-info/METADATA",
                "Name: tz-ps-conductor\\nRequires-Python: " + requires + "\\n",
            )
    sys.exit(int(os.environ.get("FAKE_GH_DOWNLOAD_EXIT", "0")))
"""

# Stands in for uv: `venv` writes the two programs the script then calls, each of which
# records its own arguments and the config document it was given.
_FAKE_UV = f"""#!{sys.executable}
import json, os, pathlib, stat, sys
arguments = sys.argv[1:]
with open(os.environ["FAKE_CALLS"], "a", encoding="utf-8") as calls:
    calls.write(json.dumps(["uv", *arguments]) + "\\n")
if arguments[:1] == ["venv"]:
    binaries = pathlib.Path(arguments[-1]) / "bin"
    binaries.mkdir(parents=True, exist_ok=True)
    for name in ("python", "tz-ps-conductor"):
        program = binaries / name
        program.write_text(
            "#!{sys.executable}\\n"
            "import json, os, sys\\n"
            "with open(os.environ['FAKE_CALLS'], 'a', encoding='utf-8') as calls:\\n"
            "    calls.write(json.dumps({{\\n"
            "        'program': %r,\\n"
            "        'arguments': sys.argv[1:],\\n"
            "        'config': os.environ.get('TZ_PS_CONDUCTOR_CONFIG'),\\n"
            "    }}) + '\\\\n')\\n"
            "sys.exit(int(os.environ.get('FAKE_PROGRAM_EXIT', '0')))\\n" % name,
            encoding="utf-8",
        )
        program.chmod(program.stat().st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
"""


class _ScriptRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[Any]


def _run_script(tmp_path: Path, environment: dict[str, str], *arguments: str) -> _ScriptRun:
    binaries = tmp_path / "bin"
    binaries.mkdir(exist_ok=True)
    _write_executable(binaries / "gh", _FAKE_GH)
    _write_executable(binaries / "uv", _FAKE_UV)
    calls = tmp_path / "calls"
    calls.unlink(missing_ok=True)
    process = subprocess.run(
        [str(_SCRIPT), *arguments],
        env={
            "PATH": f"{binaries}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "FAKE_CALLS": str(calls),
            "FAKE_TAG": "v1.2.3",
            "FAKE_WHEEL": _WHEEL,
            "FAKE_JQ": shutil.which("jq") or "jq",
            **environment,
        },
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
    )
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _ScriptRun(process.returncode, process.stderr, [json.loads(line) for line in lines])


def _write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def _find_program_call(run: _ScriptRun, program: str) -> dict[str, Any]:
    return next(call for call in run.calls if isinstance(call, dict) and call["program"] == program)


def _find_command(run: _ScriptRun, *prefix: str) -> list[str]:
    return next(
        call for call in run.calls if isinstance(call, list) and call[: len(prefix)] == list(prefix)
    )


def _work_arguments(tmp_path: Path) -> list[str]:
    return ["--work", str(tmp_path / "work")]


def _build_release(
    tag: str,
    published: str,
    *,
    is_draft: bool = False,
    is_prerelease: bool = False,
    has_wheel: bool = True,
) -> dict[str, Any]:
    assets = [{"name": f"tz_ps_conductor-{tag}-py3-none-any.whl"}] if has_wheel else []
    return {
        "tag_name": tag,
        "draft": is_draft,
        "prerelease": is_prerelease,
        "published_at": published,
        "assets": [*assets, {"name": "notes.txt"}],
    }


def test_it_downloads_the_wheel_of_the_tag_the_release_listing_answers(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 0, run.stderr
    download = _find_command(run, "gh", "release", "download")
    assert download[3] == "v1.2.3"
    assert "--pattern" in download and download[download.index("--pattern") + 1] == "*.whl"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_the_release_listing_answers_the_release_published_last_that_carries_a_wheel(
    tmp_path: Path,
) -> None:
    # Arrange
    releases = [
        _build_release("v9.9.9", "2026-12-03T13:00:00Z", is_draft=True),
        _build_release("v2.0.0", "2026-12-02T13:00:00Z", has_wheel=False),
        _build_release("v1.9.0", "2026-11-30T13:00:00Z"),
        _build_release("v1.9.1", "2026-12-01T13:00:00Z"),
    ]

    # Act
    run = _run_script(tmp_path, {"FAKE_RELEASES": json.dumps(releases)}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 0, run.stderr
    assert _find_command(run, "gh", "release", "download")[3] == "v1.9.1"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_the_release_listing_leaves_the_nightlies_out(tmp_path: Path) -> None:
    """The data a person holds comes from a release they installed, so a chain of nights
    reading one another proves nothing about an rc's root."""
    # Arrange
    releases = [
        _build_release("v0.0.1-nightly.20261204", "2026-12-04T03:00:00Z"),
        _build_release("v1.9.1", "2026-12-01T13:00:00Z"),
    ]

    # Act
    run = _run_script(tmp_path, {"FAKE_RELEASES": json.dumps(releases)}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 0, run.stderr
    assert _find_command(run, "gh", "release", "download")[3] == "v1.9.1"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_it_fails_when_no_release_of_the_listing_carries_a_wheel(tmp_path: Path) -> None:
    # Arrange
    releases = [_build_release("v2.0.0", "2026-12-02T13:00:00Z", has_wheel=False)]

    # Act
    run = _run_script(tmp_path, {"FAKE_RELEASES": json.dumps(releases)}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 1
    assert "nothing to read back" in run.stderr


def _seed_both_releases(
    tmp_path: Path, releases: list[dict[str, Any]], *, page_size: int = 100
) -> list[_ScriptRun]:
    environment = {"FAKE_RELEASES": json.dumps(releases), "FAKE_PAGE_SIZE": str(page_size)}
    return [
        _run_script(tmp_path, environment, *_work_arguments(tmp_path), "--release", release)
        for release in ("newest", "full")
    ]


def _find_seeded_tag(run: _ScriptRun) -> str | None:
    calls = [call for call in run.calls if isinstance(call, dict) and call["program"] == "python"]
    if not calls:
        return None
    arguments = calls[0]["arguments"]
    return str(arguments[arguments.index("--tag") + 1])


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_a_newest_pre_release_reads_the_newest_full_release_as_well(tmp_path: Path) -> None:
    """Most people upgrade from the last full release, not from the release candidate
    published after it."""
    # Arrange
    releases = [
        _build_release("v1.0.0", "2026-11-01T13:00:00Z"),
        _build_release("v1.0.1", "2026-11-15T13:00:00Z"),
        _build_release("v1.1.0-rc.1", "2026-12-01T13:00:00Z", is_prerelease=True),
        _build_release("v1.1.0-rc.2", "2026-12-02T13:00:00Z", is_prerelease=True),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases)

    # Assert
    assert newest.returncode == 0, newest.stderr
    assert full.returncode == 0, full.stderr
    assert _find_seeded_tag(newest) == "v1.1.0-rc.2"
    assert _find_seeded_tag(full) == "v1.0.1"
    seeding = _find_program_call(full, "python")["arguments"]
    assert seeding[seeding.index("--manifest") + 1] == str(
        tmp_path / "work" / "full" / "NON_VERSIONED" / "seeded.json"
    )


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_a_newest_full_release_is_the_only_release_read(tmp_path: Path) -> None:
    # Arrange
    releases = [
        _build_release("v1.1.0-rc.2", "2026-12-02T13:00:00Z", is_prerelease=True),
        _build_release("v1.1.0", "2026-12-03T13:00:00Z"),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases)

    # Assert
    assert newest.returncode == 0, newest.stderr
    assert _find_seeded_tag(newest) == "v1.1.0"
    assert full.returncode == 0, full.stderr
    assert _find_seeded_tag(full) is None
    assert "no second release to read" in full.stderr
    assert (tmp_path / "work" / "full" / "NON_VERSIONED" / "no-second-release").is_file()
    assert not (tmp_path / "work" / "full" / "NON_VERSIONED" / "root").exists()


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_no_full_release_leaves_the_newest_pre_release_the_only_release_read(
    tmp_path: Path,
) -> None:
    # Arrange
    releases = [
        _build_release("v1.0.0-rc.1", "2026-12-01T13:00:00Z", is_prerelease=True),
        _build_release("v1.0.0-rc.2", "2026-12-02T13:00:00Z", is_prerelease=True),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases)

    # Assert
    assert _find_seeded_tag(newest) == "v1.0.0-rc.2"
    assert full.returncode == 0, full.stderr
    assert _find_seeded_tag(full) is None
    assert "no second release to read" in full.stderr


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_the_full_release_read_leaves_a_full_release_with_no_wheel_out(tmp_path: Path) -> None:
    # Arrange
    releases = [
        _build_release("v1.0.0", "2026-12-01T13:00:00Z"),
        _build_release("v1.0.1", "2026-12-02T13:00:00Z", has_wheel=False),
        _build_release("v1.1.0-rc.1", "2026-12-03T13:00:00Z", is_prerelease=True),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases)

    # Assert
    assert _find_seeded_tag(newest) == "v1.1.0-rc.1"
    assert _find_seeded_tag(full) == "v1.0.0"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_the_full_release_read_leaves_the_nightlies_and_the_drafts_out(tmp_path: Path) -> None:
    # Arrange
    releases = [
        _build_release("v1.0.0", "2026-11-01T13:00:00Z"),
        _build_release("v1.0.1", "2026-11-20T13:00:00Z", is_draft=True),
        _build_release("v0.0.1-nightly.20261125", "2026-11-25T03:00:00Z"),
        _build_release("v1.1.0-rc.1", "2026-12-01T13:00:00Z", is_prerelease=True),
        _build_release("v1.1.0-rc.2", "2026-12-02T13:00:00Z", is_prerelease=True, is_draft=True),
        _build_release("v0.0.1-nightly.20261204", "2026-12-04T03:00:00Z", is_prerelease=True),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases)

    # Assert
    assert _find_seeded_tag(newest) == "v1.1.0-rc.1"
    assert _find_seeded_tag(full) == "v1.0.0"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_a_full_release_on_a_later_page_than_the_pre_releases_is_read_as_well(
    tmp_path: Path,
) -> None:
    # Arrange
    releases = [
        _build_release("v1.1.0-rc.1", "2026-12-01T13:00:00Z", is_prerelease=True),
        _build_release("v1.1.0-rc.2", "2026-12-02T13:00:00Z", is_prerelease=True),
        _build_release("v1.0.0", "2026-11-01T13:00:00Z"),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases, page_size=2)

    # Assert
    assert _find_seeded_tag(newest) == "v1.1.0-rc.2"
    assert _find_seeded_tag(full) == "v1.0.0"


@pytest.mark.skipif(shutil.which("jq") is None, reason="the release listing is chosen with jq")
def test_the_newest_of_each_sort_is_chosen_across_pages_in_any_order(tmp_path: Path) -> None:
    """Each page answers its own newest release and its own newest full release, and the
    listing is ordered by the day a release was created, so a later page can hold a newer
    one of either sort."""
    # Arrange
    releases = [
        _build_release("v1.0.0", "2026-11-01T13:00:00Z"),
        _build_release("v1.1.0-rc.1", "2026-11-10T13:00:00Z", is_prerelease=True),
        _build_release("v1.0.1", "2026-11-20T13:00:00Z"),
        _build_release("v1.1.0-rc.2", "2026-12-01T13:00:00Z", is_prerelease=True),
    ]

    # Act
    newest, full = _seed_both_releases(tmp_path, releases, page_size=2)

    # Assert
    assert _find_seeded_tag(newest) == "v1.1.0-rc.2"
    assert _find_seeded_tag(full) == "v1.0.1"


def _write_a_seeding_that_fills_nothing(tmp_path: Path) -> Path:
    script = tmp_path / "seed-nothing.sh"
    _write_executable(script, "#!/bin/sh\nexit 0\n")
    return script


def test_a_newest_seeding_that_wrote_no_manifest_fails_the_read_back_rather_than_skipping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A skipped read lets release.yml publish having read nothing, so only a ``full``
    seeding may come back empty."""
    # Arrange
    monkeypatch.setattr(
        "tests.test_reading_the_last_release_data._SCRIPT",
        _write_a_seeding_that_fills_nothing(tmp_path),
    )

    # Act
    try:
        _seed(tmp_path / "work", "newest", WarehouseKind.NON_VERSIONED, None)
    except pytest.skip.Exception:
        pytest.fail("a newest seeding with no manifest skipped its tests")
    except FileNotFoundError:
        return

    # Assert
    pytest.fail("a newest seeding with no manifest read nothing and raised nothing")


def test_a_full_seeding_with_no_second_release_skips_the_read_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(
        "tests.test_reading_the_last_release_data._SCRIPT",
        _write_a_seeding_that_fills_nothing(tmp_path),
    )
    seeding = tmp_path / "work" / "full" / WarehouseKind.NON_VERSIONED.value
    seeding.mkdir(parents=True)
    (seeding / "no-second-release").touch()

    # Act / Assert
    with pytest.raises(pytest.skip.Exception, match="no full release"):
        _seed(tmp_path / "work", "full", WarehouseKind.NON_VERSIONED, None)


def test_a_full_seeding_that_wrote_nothing_without_saying_why_fails_the_read_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(
        "tests.test_reading_the_last_release_data._SCRIPT",
        _write_a_seeding_that_fills_nothing(tmp_path),
    )

    # Act
    try:
        _seed(tmp_path / "work", "full", WarehouseKind.NON_VERSIONED, None)
    except pytest.skip.Exception:
        pytest.fail("a full seeding with no manifest and no reason skipped its tests")
    except FileNotFoundError:
        return

    # Assert
    pytest.fail("a full seeding with no manifest read nothing and raised nothing")


def test_it_refuses_a_release_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--release", "oldest")

    # Assert
    assert run.returncode == 64
    assert "not 'oldest'" in run.stderr
    assert run.calls == []


def test_it_installs_the_wheel_with_the_postgresql_extra_into_a_virtualenv(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    install = _find_command(run, "uv", "pip", "install")
    assert install[-1] == (
        f"{tmp_path / 'work' / 'wheel' / _CHECKOUT / 'v1.2.3' / _WHEEL}[postgresql]"
    )


def test_it_seeds_the_demo_project_before_it_fills_the_root(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    seed = _find_program_call(run, "tz-ps-conductor")
    assert seed["arguments"] == ["seed"]
    assert run.calls.index(seed) < run.calls.index(_find_program_call(run, "python"))


def test_it_gives_both_programs_the_root_and_the_kind_as_one_config_document(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--kind", "GIT")

    # Assert
    storage = json.loads(_find_program_call(run, "tz-ps-conductor")["config"])["storage"]
    assert storage == {
        "root_path": str(tmp_path / "work" / "GIT" / "root"),
        "warehouse_kind": "GIT",
    }


def test_it_gives_a_postgresql_run_the_database_the_caller_named(tmp_path: Path) -> None:
    # Act
    run = _run_script(
        tmp_path,
        {},
        *_work_arguments(tmp_path),
        "--kind",
        "POSTGRESQL",
        "--database-url",
        "postgresql+asyncpg://conductor@localhost:5432/upgrade",
    )

    # Assert
    storage = json.loads(_find_program_call(run, "python")["config"])["storage"]
    assert storage["warehouse_settings"] == {
        "url": "postgresql+asyncpg://conductor@localhost:5432/upgrade"
    }


def test_it_runs_the_seeding_program_with_the_release_it_installed(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    arguments = _find_program_call(run, "python")["arguments"]
    assert arguments[0] == str(REPOSITORY / "scripts" / "fill_a_root_with_the_last_release.py")
    assert arguments[arguments.index("--tag") + 1] == "v1.2.3"
    assert arguments[arguments.index("--manifest") + 1] == str(
        tmp_path / "work" / "NON_VERSIONED" / "seeded.json"
    )


def test_a_second_kind_reuses_the_wheel_and_the_virtualenv_of_the_same_release(
    tmp_path: Path,
) -> None:
    # Arrange
    _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--kind", "GIT")

    # Assert
    assert run.returncode == 0, run.stderr
    assert not any(
        isinstance(call, list) and call[:2] in (["gh", "release"], ["uv", "venv"])
        for call in run.calls
    )


def test_every_kind_of_one_work_directory_reads_one_release(tmp_path: Path) -> None:
    """A release published between two kinds would leave the run with no answer about
    either release, and a listing one kind cannot read would cost that kind its seeding."""
    # Arrange
    _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Act
    run = _run_script(tmp_path, {"FAKE_TAG": "v9.9.9"}, *_work_arguments(tmp_path), "--kind", "GIT")

    # Assert
    assert run.returncode == 0, run.stderr
    arguments = _find_program_call(run, "python")["arguments"]
    assert arguments[arguments.index("--tag") + 1] == "v1.2.3"
    assert not any(isinstance(call, list) and call[:2] == ["gh", "api"] for call in run.calls)


def test_a_first_run_whose_listing_it_cannot_read_fails(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {"FAKE_GH_API_EXIT": "1"}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 1
    assert "could not be read to its end" in run.stderr


def test_a_listing_that_fails_after_a_page_pins_nothing(tmp_path: Path) -> None:
    """gh prints a page before it fails, and the newest release can be on a page it never
    reached, so the partial answer must not be pinned or installed."""
    # Act
    run = _run_script(tmp_path, {"FAKE_GH_API_PARTIAL": "1"}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 1
    assert "could not be read to its end" in run.stderr
    assert not (tmp_path / "work" / _CHECKOUT / "release").exists()
    assert not any(isinstance(call, list) and call[:2] == ["gh", "release"] for call in run.calls)


def test_a_download_that_failed_caches_no_wheel(tmp_path: Path) -> None:
    """gh can write part of a file and then fail, and this function runs where bash turns
    errexit off, so an unread status would install that file on every later run."""
    # Act
    run = _run_script(tmp_path, {"FAKE_GH_DOWNLOAD_EXIT": "1"}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode != 0
    assert "could not be downloaded" in run.stderr
    assert not list((tmp_path / "work" / "wheel").rglob("*.whl"))
    assert not any(isinstance(call, dict) and call["program"] == "python" for call in run.calls)


def test_a_seeding_that_failed_fails_the_run(tmp_path: Path) -> None:
    """Whichever side failed, the run proved nothing. The nightly runs it in a leg its
    release does not wait on, and release.yml waits on that leg, so the run says so
    rather than passing."""
    # Act
    run = _run_script(tmp_path, {"FAKE_PROGRAM_EXIT": "1"}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 1
    assert "proves nothing about reading" in run.stderr


def test_it_holds_the_dependencies_to_the_day_the_release_was_published(tmp_path: Path) -> None:
    """A newer dependency can write what no install of that release ever wrote: DuckDB
    writes the parquet, and the release allows every 1.x of it."""
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    install = _find_command(run, "uv", "pip", "install")
    assert install[install.index("--exclude-newer") + 1] == "2026-01-01T00:00:00Z"


def test_it_builds_the_virtualenv_on_the_python_the_wheel_allows(tmp_path: Path) -> None:
    """The branch's UV_PYTHON names the python the branch's tests run on, which a release
    published before a raised floor may not support."""
    # Act
    run = _run_script(
        tmp_path,
        {"FAKE_REQUIRES_PYTHON": ">=3.13,<3.15", "UV_PYTHON": "3.14"},
        *_work_arguments(tmp_path),
    )

    # Assert
    assert run.returncode == 0, run.stderr
    venv = _find_command(run, "uv", "venv")
    assert venv[venv.index("--python") + 1] == "3.13"


def test_two_repositories_that_published_one_tag_keep_their_own_virtualenvs(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--repo", "a-fork/conductor")

    # Assert
    assert run.returncode == 0, run.stderr
    assert _find_command(run, "uv", "venv")[-1] == str(
        tmp_path / "work" / "venv" / "a-fork" / "conductor" / "v1.2.3"
    )


def test_it_refuses_a_kind_it_does_not_know(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--kind", "SQLITE")

    # Assert
    assert run.returncode == 64
    assert "not 'SQLITE'" in run.stderr
    assert run.calls == []


def test_it_refuses_a_postgresql_run_that_names_no_database(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path), "--kind", "POSTGRESQL")

    # Assert
    assert run.returncode == 64
    assert "--database-url" in run.stderr


def test_it_refuses_a_run_that_names_no_work_directory(tmp_path: Path) -> None:
    # Act
    run = _run_script(tmp_path, {})

    # Assert
    assert run.returncode == 64
    assert "Usage" in run.stderr


def test_a_new_release_is_installed_rather_than_the_wheel_already_downloaded(
    tmp_path: Path,
) -> None:
    """`make seed-with-the-last-release` removes the pin, which is what a person does to
    read the release published most recently."""
    # Arrange
    _run_script(tmp_path, {}, *_work_arguments(tmp_path))
    (tmp_path / "work" / _CHECKOUT / "release").unlink()

    # Act
    run = _run_script(tmp_path, {"FAKE_TAG": "v1.3.0"}, *_work_arguments(tmp_path), "--kind", "GIT")

    # Assert
    assert run.returncode == 0, run.stderr
    assert _find_command(run, "gh", "release", "download")[3] == "v1.3.0"
    assert _find_command(run, "uv", "venv")[-1] == str(
        tmp_path / "work" / "venv" / _CHECKOUT / "v1.3.0"
    )


def test_a_failed_install_is_built_again_rather_than_used(tmp_path: Path) -> None:
    # Arrange
    venv = tmp_path / "work" / "venv" / _CHECKOUT / "v1.2.3" / "bin"
    venv.mkdir(parents=True)
    (venv / "python").write_text("", encoding="utf-8")

    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 0, run.stderr
    assert _find_command(run, "uv", "venv")[-1] == str(
        tmp_path / "work" / "venv" / _CHECKOUT / "v1.2.3"
    )


def test_it_refuses_a_work_directory_that_would_break_the_config_document(
    tmp_path: Path,
) -> None:
    # Act
    run = _run_script(tmp_path, {}, "--work", str(tmp_path / 'wo"rk'))

    # Assert
    assert run.returncode == 64
    assert "no quote, no backslash and no control character" in run.stderr


def test_it_refuses_to_seed_a_root_it_already_filled(tmp_path: Path) -> None:
    # Arrange
    _run_script(tmp_path, {}, *_work_arguments(tmp_path))
    (tmp_path / "work" / "NON_VERSIONED" / "root" / "held").write_text("", encoding="utf-8")

    # Act
    run = _run_script(tmp_path, {}, *_work_arguments(tmp_path))

    # Assert
    assert run.returncode == 1
    assert "already holds a seeded root" in run.stderr


def test_it_names_no_database_url_in_the_message_that_refuses_one(tmp_path: Path) -> None:
    # Act
    run = _run_script(
        tmp_path,
        {},
        *_work_arguments(tmp_path),
        "--kind",
        "POSTGRESQL",
        "--database-url",
        'postgresql+asyncpg://conductor:se"cret@localhost:5432/upgrade',
    )

    # Assert
    assert run.returncode == 64
    assert 'se"cret' not in run.stderr
