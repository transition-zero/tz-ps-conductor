"""Loaded by file path because ci_scripts is not part of the installed package."""

from __future__ import annotations

import importlib.util
import json
import sys
from importlib.metadata import version
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND


def _load_script() -> ModuleType:
    path = BACKEND / "ci_scripts" / "sbom.py"
    spec = importlib.util.spec_from_file_location("sbom", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


sbom = _load_script()

_FAKES = pytest.mark.skipif(
    sys.platform == "win32", reason="the fake uv and pnpm are scripts run through their #! line"
)

# Stands in for uv and pnpm: prints FAKE_<NAME>_OUTPUT, or a CycloneDX SBOM of FAKE_<NAME>.
_FAKE = f"""#!{sys.executable}
import json, os, sys
name = os.path.basename(sys.argv[0]).upper()
output = os.environ.get(f"FAKE_{{name}}_OUTPUT")
if output is None:
    components = json.loads(os.environ[f"FAKE_{{name}}"])
    output = json.dumps({{"bomFormat": "CycloneDX", "components": components}})
sys.stdout.write(output)
"""

_UV = [{"type": "library", "name": "pandas", "version": "3.0.5", "purl": "pkg:pypi/pandas@3.0.5"}]
_PNPM = [
    {"type": "library", "name": "react", "version": "19.2.0", "purl": "pkg:npm/react@19.2.0"},
    {
        "type": "library",
        "group": "@tz-ps-conductor",
        "name": "sdk",
        "version": "file:../frontend-sdk",
        "purl": "pkg:npm/%40tz-ps-conductor/sdk@file:../frontend-sdk",
    },
]


@pytest.fixture
def fake_tools(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name in ("uv", "pnpm"):
        (bin_dir / name).write_text(_FAKE, encoding="utf-8")
        (bin_dir / name).chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_dir))
    monkeypatch.setenv("FAKE_UV", json.dumps(_UV))
    monkeypatch.setenv("FAKE_PNPM", json.dumps(_PNPM))
    return tmp_path


def _purls(path: Path) -> list[str]:
    bom: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    assert bom["bomFormat"] == "CycloneDX"
    return [component["purl"] for component in bom["components"]]


@_FAKES
def test_the_wheel_sbom_lists_the_locked_python_and_npm_packages_but_not_our_own(
    fake_tools: Path,
) -> None:
    # Arrange
    output = fake_tools / "wheel.cdx.json"

    # Act
    status = sbom.main(["wheel", "--version", "1.2.3", "--output", str(output)])

    # Assert
    assert status == 0
    assert _purls(output) == ["pkg:npm/react@19.2.0", "pkg:pypi/pandas@3.0.5"]


@_FAKES
def test_the_wheel_sbom_fails_when_uv_does_not_write_cyclonedx(
    fake_tools: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    monkeypatch.setenv("FAKE_UV_OUTPUT", json.dumps({"spdxVersion": "SPDX-2.3"}))
    output = fake_tools / "wheel.cdx.json"

    # Act
    status = sbom.main(["wheel", "--version", "1.2.3", "--output", str(output)])

    # Assert
    assert status == 1
    assert "uv export did not write a CycloneDX SBOM" in capsys.readouterr().err
    assert not output.exists()


@_FAKES
def test_the_wheel_sbom_fails_when_a_component_has_no_version(
    fake_tools: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    monkeypatch.setenv("FAKE_UV", json.dumps([{"name": "pandas", "purl": "pkg:pypi/pandas"}]))

    # Act
    status = sbom.main(["wheel", "--version", "1.2.3", "--output", str(fake_tools / "out")])

    # Assert
    assert status == 1
    assert "no version or purl: pandas" in capsys.readouterr().err


@_FAKES
def test_the_installer_sbom_lists_what_is_installed_with_python_and_electron(
    fake_tools: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    electron = fake_tools / "desktop" / "node_modules" / "electron"
    electron.mkdir(parents=True)
    (electron / "package.json").write_text('{"version": "45.6.1"}', encoding="utf-8")
    monkeypatch.setattr(sbom, "REPOSITORY", fake_tools)
    outputs = [fake_tools / "a.exe.cdx.json", fake_tools / "b.exe.cdx.json"]

    # Act
    status = sbom.main(
        ["installer", "--version", "1.2.3", *(f"--output={path}" for path in outputs)]
    )

    # Assert
    assert status == 0
    purls = _purls(outputs[0])
    assert purls == _purls(outputs[1])
    assert f"pkg:pypi/pydantic@{version('pydantic')}" in purls
    assert "pkg:npm/electron@45.6.1" in purls
    assert "pkg:npm/react@19.2.0" in purls
    assert any(purl.startswith("pkg:generic/cpython@3.") for purl in purls)
    assert not [purl for purl in purls if purl.startswith("pkg:pypi/tz-ps-")]


def _distribution(name: str, version: str) -> SimpleNamespace:
    return SimpleNamespace(metadata={"Name": name}, version=version)


def test_tz_highs_is_named_for_its_github_release_with_upstream_highs_nested(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(
        sbom, "distributions", lambda: [_distribution("tz_highspy_extras", "1.0.0+highs1.16.0")]
    )

    # Act
    [found] = sbom.installed()

    # Assert
    upstream = "pkg:pypi/highspy-extras@1.16.0"
    assert found["purl"] == "pkg:generic/transition-zero/tz-highspy-extras@1.0.0%2Bhighs1.16.0"
    assert [nested["purl"] for nested in found["components"]] == [upstream]
    assert [ancestor["purl"] for ancestor in found["pedigree"]["ancestors"]] == [upstream]


def test_tz_highs_fails_when_its_version_names_no_highs_release(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(sbom, "distributions", lambda: [_distribution("tz-highspy", "1.0.0")])

    # Act / Assert
    with pytest.raises(sbom.SbomError, match="tz-highspy 1.0.0 does not name the HiGHS release"):
        sbom.installed()


def _write(directory: Path, *names: str) -> list[Path]:
    paths = [directory / name for name in names]
    for path in paths:
        bom = {"bomFormat": "CycloneDX", "components": _UV} if path.suffix == ".json" else {}
        path.write_text(json.dumps(bom), encoding="utf-8")
    return paths


def test_the_check_passes_when_the_wheel_and_each_installer_has_an_sbom(tmp_path: Path) -> None:
    # Arrange
    files = _write(
        tmp_path,
        "pkg-1.2.3-py3-none-any.whl",
        "pkg-1.2.3-py3-none-any.whl.cdx.json",
        "pkg-1.2.3.tar.gz",
        "pkg-1.2.3-win-x64.exe",
        "pkg-1.2.3-win-x64.exe.cdx.json",
        "pkg-1.2.3-win-x64.exe.blockmap",
        "pkg-1.2.3-mac-arm64.dmg",
        "pkg-1.2.3-mac-arm64.dmg.cdx.json",
        "pkg-1.2.3-linux-x86_64.AppImage",
        "pkg-1.2.3-linux-x86_64.AppImage.cdx.json",
    )

    # Act
    status = sbom.main(["check", *map(str, files)])

    # Assert
    assert status == 0


def test_the_check_fails_naming_the_installer_without_an_sbom(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    files = _write(
        tmp_path,
        "pkg-1.2.3-py3-none-any.whl",
        "pkg-1.2.3-py3-none-any.whl.cdx.json",
        "pkg-1.2.3-mac-arm64.dmg",
    )

    # Act
    status = sbom.main(["check", *map(str, files)])

    # Assert
    assert status == 1
    assert "pkg-1.2.3-mac-arm64.dmg has no pkg-1.2.3-mac-arm64.dmg.cdx.json" in (
        capsys.readouterr().err
    )


def test_the_check_fails_when_an_sbom_names_a_component_without_a_version(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    wheel, bom_file = _write(tmp_path, "pkg.whl", "pkg.whl.cdx.json")
    bom_file.write_text(
        json.dumps({"bomFormat": "CycloneDX", "components": [{"name": "pandas", "purl": "x"}]}),
        encoding="utf-8",
    )

    # Act
    status = sbom.main(["check", str(wheel), str(bom_file)])

    # Assert
    assert status == 1
    assert "no version or purl: pandas" in capsys.readouterr().err


def test_the_check_fails_when_given_no_wheel_or_installer(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Act
    status = sbom.main(["check", *map(str, _write(tmp_path, "pkg.tar.gz"))])

    # Assert
    assert status == 1
    assert "no wheel or installer" in capsys.readouterr().err
