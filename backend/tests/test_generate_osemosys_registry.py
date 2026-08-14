"""The OSeMOSYS registry generator's guards.

The generator itself needs tz-osemosys, which is deliberately not installed in
this workspace (its solver pins conflict with the PyPSA stack), so these cover
the parts that run without it: the version pin and the drift check.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "generate_osemosys_registry.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_osemosys_registry", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


generator = _load()


def test_the_source_version_is_pinned_exactly(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(_SCRIPT.parents[1])
    pinned = generator.pinned_version()
    assert pinned.count(".") >= 1 and all(part.isdigit() for part in pinned.split("."))


def test_generating_from_an_unpinned_environment_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Without this the artefact silently tracks whatever version the resolver
    # picked, so an upstream release becomes drift on an unrelated pull request.
    monkeypatch.chdir(_SCRIPT.parents[1])
    monkeypatch.setattr(generator, "version", lambda _: "0.0.1")

    with pytest.raises(SystemExit) as raised:
        generator.require_pinned_version()
    assert "0.0.1" in str(raised.value) and generator.pinned_version() in str(raised.value)


def test_a_hand_edited_artefact_fails_the_drift_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(_SCRIPT.parents[1])
    monkeypatch.setattr(generator, "require_pinned_version", lambda: None)
    monkeypatch.setattr(generator, "_rendered", lambda: '{"generated": true}\n')

    edited = tmp_path / "osemosys.gen.json"
    edited.write_text('{"generated": true, "and then": "edited by hand"}\n')
    monkeypatch.setattr(generator, "ARTEFACT", edited)
    monkeypatch.setattr(sys, "argv", ["generate_osemosys_registry.py", "--check"])

    assert generator.main() == 1
    assert "stale or hand-edited" in capsys.readouterr().err


def test_a_missing_artefact_fails_the_drift_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(_SCRIPT.parents[1])
    monkeypatch.setattr(generator, "require_pinned_version", lambda: None)
    monkeypatch.setattr(generator, "_rendered", lambda: "{}\n")
    monkeypatch.setattr(generator, "ARTEFACT", tmp_path / "absent.json")
    monkeypatch.setattr(sys, "argv", ["generate_osemosys_registry.py", "--check"])

    assert generator.main() == 1
    assert "missing" in capsys.readouterr().err


def test_the_drift_check_runs_in_ci() -> None:
    # A vendored artefact with no drift check is a file that quietly stops
    # matching its source. It must also run without syncing the workspace:
    # tz-osemosys's solver pins conflict with the PyPSA stack, so it can only
    # ever be installed into an ephemeral environment.
    import yaml

    workflow = Path(__file__).parents[2] / ".github" / "workflows" / "backend.yml"
    jobs = yaml.safe_load(workflow.read_text())["jobs"]
    job = jobs.get("osemosys-registry-drift")
    assert job is not None, "no osemosys-registry-drift job in backend.yml"

    steps = job["steps"]
    assert any("osemosys-registry-check" in str(step.get("run", "")) for step in steps)
    assert not any("uv sync" in str(step.get("run", "")) for step in steps)
