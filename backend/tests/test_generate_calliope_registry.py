"""The Calliope registry generator: regeneration from the pinned maths, the drift check
and the version skew check."""

from __future__ import annotations

import importlib.metadata
import importlib.util
import json
import sys
from functools import cache
from pathlib import Path
from types import ModuleType

import pytest

_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "generate_calliope_registry.py"


@cache
def _generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_calliope_registry", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _write(path: Path, body: str) -> Path:
    path.write_text(body, encoding="utf-8")
    return path


def test_regenerating_from_the_pinned_maths_reproduces_the_artefact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    import calliope

    generator = _generator()
    version = generator.pinned_calliope_version(generator.PYPROJECT)
    # The tag's maths files are byte for byte the installed wheel's, so the test reads
    # the wheel in place of GitHub and needs no network. `make calliope-registry-check` fetches.
    assert importlib.metadata.version("calliope") == version
    math_dir = Path(calliope.__file__).parent / "math"
    prefix = f"{generator.RAW_BASE}/v{version}/src/calliope/math/"
    fetched: list[str] = []

    def fetch_installed(url: str) -> str:
        assert url.startswith(prefix), url
        fetched.append(url)
        return (math_dir / url.removeprefix(prefix)).read_text(encoding="utf-8")

    monkeypatch.setattr(generator, "fetch_text", fetch_installed)

    # Act
    generated = generator.render(generator.build_registry(version))

    # Assert
    assert len(fetched) == len(generator.BUILTIN_MATH_FILES)
    assert generated == generator.OUTPUT.read_text(encoding="utf-8")


def test_a_parameter_named_only_in_a_where_is_not_series_capable() -> None:
    # Arrange
    maths = {
        "parameters": {
            "tested": {"resample_method": "mean"},
            "read": {"resample_method": "mean"},
        },
        "constraints": {
            "over_time": {
                "foreach": ["nodes", "timesteps"],
                "where": "tested",
                "equations": [{"where": "tested", "expression": "flow_out <= read"}],
            }
        },
    }

    # Act
    entries = _generator().build_entries({"base": maths})

    # Assert
    assert entries["read"]["series"] is True
    assert entries["tested"]["series"] is False


@pytest.mark.parametrize(
    "condition",
    ["compared>0", "compared == 1", "compared != 0", "compared<=2", "flow_cap AND compared >= 1"],
)
def test_a_parameter_compared_in_a_where_over_timesteps_is_series_capable(
    condition: str,
) -> None:
    # Arrange
    maths = {
        "parameters": {"compared": {"resample_method": "mean"}},
        "constraints": {
            "over_time": {
                "foreach": ["nodes", "timesteps"],
                "equations": [{"where": condition, "expression": "flow_out <= 1"}],
            }
        },
    }

    # Act
    entries = _generator().build_entries({"base": maths})

    # Assert
    assert entries["compared"]["series"] is True


@pytest.mark.parametrize(
    "condition",
    ["sum(flow_cap, over=keyword) > 0", "config.keyword == True", "get_val_at_index(keyword=0)"],
)
def test_a_name_that_is_not_a_compared_parameter_in_a_where_is_not_series_capable(
    condition: str,
) -> None:
    # Arrange
    maths = {
        "parameters": {"keyword": {"resample_method": "mean"}},
        "constraints": {
            "over_time": {
                "foreach": ["nodes", "timesteps"],
                "equations": [{"where": condition, "expression": "flow_out <= 1"}],
            }
        },
    }

    # Act
    entries = _generator().build_entries({"base": maths})

    # Assert
    assert entries["keyword"]["series"] is False


@pytest.mark.parametrize("named", ["sub_expressions", "slices"])
def test_a_parameter_read_by_a_sub_expression_named_where_is_series_capable(named: str) -> None:
    # Arrange
    maths = {
        "parameters": {"read": {"resample_method": "mean"}},
        "constraints": {
            "over_time": {
                "foreach": ["nodes", "timesteps"],
                "equations": [{"expression": "flow_out <= $where"}],
                named: {"where": [{"expression": "read"}]},
            }
        },
    }

    # Act
    entries = _generator().build_entries({"base": maths})

    # Assert
    assert entries["read"]["series"] is True


def test_a_hand_edit_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    generator = _generator()
    committed = generator.OUTPUT.read_text(encoding="utf-8")
    document = json.loads(committed)
    document["entries"]["cost_flow_cap"]["default"] = 1
    edited = _write(tmp_path / "calliope.gen.json", generator.render(document))
    monkeypatch.setattr(generator, "OUTPUT", edited)

    # Act
    exit_code = generator.check(committed, "0.7.0")

    # Assert
    assert exit_code == 1
    assert "content hash" in capsys.readouterr().out


def test_a_missing_artefact_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    generator = _generator()
    monkeypatch.setattr(generator, "OUTPUT", tmp_path / "absent.json")

    assert generator.check(generator.render({"content_hash": ""}), "0.7.0") == 1
    assert "make calliope-registry" in capsys.readouterr().out


def test_an_artefact_out_of_date_with_its_source_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange: a well-formed artefact whose hash matches its own content, but which is
    # not what the pinned source generates.
    generator = _generator()
    document = json.loads(generator.OUTPUT.read_text(encoding="utf-8"))
    regenerated = generator.render(document)
    document["entries"]["cost_flow_cap"]["default"] = 1
    document["content_hash"] = generator.content_hash(document)
    monkeypatch.setattr(
        generator, "OUTPUT", _write(tmp_path / "calliope.gen.json", generator.render(document))
    )

    # Act / Assert
    assert generator.check(regenerated, "0.7.0") == 1
    assert "out of date" in capsys.readouterr().out


def test_a_matching_artefact_passes_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    generator = _generator()
    committed = generator.OUTPUT.read_text(encoding="utf-8")
    monkeypatch.setattr(generator, "OUTPUT", _write(tmp_path / "calliope.gen.json", committed))

    assert generator.check(committed, "0.7.0") == 0


def test_a_version_skew_with_the_solver_pin_fails_the_check(
    capsys: pytest.CaptureFixture[str],
) -> None:
    generator = _generator()

    assert generator.check_runtime_skew("0.7.0", "0.7.1") == 1
    reported = capsys.readouterr().out
    assert "0.7.0" in reported and "0.7.1" in reported
    assert generator.check_runtime_skew("0.7.0", "0.7.0") == 0


def test_the_runtime_pin_is_read_from_the_solver_dependencies(tmp_path: Path) -> None:
    generator = _generator()
    pyproject = _write(
        tmp_path / "pyproject.toml",
        '[project]\ndependencies = ["tz-ps-calliope", "calliope==0.7.1"]\n'
        '[dependency-groups]\ncalliope-registry = ["calliope==0.7.0"]\n'
        'dev = ["calliope==0.7.2"]\n',
    )

    assert generator.pinned_runtime_version(pyproject) == "0.7.1"
    assert generator.pinned_calliope_version(pyproject) == "0.7.0"


def test_the_runtime_pin_is_the_calliope_solvers() -> None:
    generator = _generator()

    assert generator.RUNTIME_PYPROJECT == (
        generator.BACKEND_DIR / "libs" / "tz_ps_solver_calliope" / "pyproject.toml"
    )


def test_a_lower_bound_is_not_a_pin(tmp_path: Path) -> None:
    generator = _generator()
    pyproject = _write(tmp_path / "pyproject.toml", '[project]\ndependencies = ["calliope>=0.7"]\n')

    with pytest.raises(generator.RegistryError, match="calliope=="):
        generator.pinned_runtime_version(pyproject)


def test_the_committed_artefact_agrees_with_both_pins() -> None:
    generator = _generator()
    artefact = generator.artefact_version(generator.OUTPUT)

    assert artefact == generator.pinned_calliope_version(generator.PYPROJECT)
    assert artefact == generator.pinned_runtime_version(generator.RUNTIME_PYPROJECT)


def test_the_drift_job_carries_no_condition() -> None:
    import yaml

    workflow = Path(__file__).parents[2] / ".github" / "workflows" / "backend.yml"
    jobs = yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"]

    job = jobs.get("calliope-registry-drift")
    assert job is not None, "no calliope-registry-drift job in backend.yml"
    assert job.get("needs") == "versions"
    checks = [
        step
        for step in job["steps"]
        if "calliope-registry-check" in str(step.get("run", ""))
        or "calliope-registry-narrowing-check" in str(step.get("run", ""))
    ]
    assert len(checks) == 2, "the drift job must run the drift and the narrowing check"
    assert "--require-baseline" in str(checks[-1]["run"])
    # An `if` on the job, on `versions` or on a check step switches the check off while
    # everything above stays true.
    assert "if" not in job
    assert "if" not in jobs["versions"]
    assert all("if" not in step for step in checks)
