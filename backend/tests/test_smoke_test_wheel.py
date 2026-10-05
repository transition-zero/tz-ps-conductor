"""Loaded by file path because ci_scripts is not part of the installed package
(see test_python_versions.py for the same pattern)."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


def _load_smoke_test_wheel() -> ModuleType:
    path = Path(__file__).parents[1] / "ci_scripts" / "smoke_test_wheel.py"
    spec = importlib.util.spec_from_file_location("smoke_test_wheel", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


smoke = _load_smoke_test_wheel()


def test_a_stalled_install_fails_the_smoke_test(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    (tmp_path / "tz_ps_composer-0.1.0-py3-none-any.whl").touch()
    calls: list[dict[str, Any]] = []

    def stall(args: list[str], **kwargs: Any) -> None:
        calls.append(kwargs)
        raise subprocess.TimeoutExpired(args, kwargs.get("timeout") or 0)

    monkeypatch.setattr(smoke.venv, "create", lambda *args, **kwargs: None)
    monkeypatch.setattr(smoke.subprocess, "run", stall)

    # Act
    status = smoke.main([str(tmp_path)])

    # Assert
    assert status == 1
    assert calls and calls[0].get("timeout") is not None
    assert "timed out" in capsys.readouterr().err
