from __future__ import annotations

import copy
import importlib.util
import json
import sys
from collections.abc import Callable
from functools import cache
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

_BACKEND = Path(__file__).parents[1]
_SCRIPT = _BACKEND / "ci_scripts" / "check_calliope_registry_narrowing.py"
_ARTEFACT = (
    _BACKEND
    / "libs"
    / "tz_ps_calliope"
    / "src"
    / "tz_ps_calliope"
    / "registry"
    / "calliope.gen.json"
)


@cache
def _check() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_calliope_registry_narrowing", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _committed() -> dict[str, Any]:
    document: dict[str, Any] = json.loads(_ARTEFACT.read_text(encoding="utf-8"))
    return document


def _remove_flow_cap_max(document: dict[str, Any]) -> None:
    del document["entries"]["flow_cap_max"]


def _change_a_lookup_dtype(document: dict[str, Any]) -> None:
    document["entries"]["cap_method"]["dtype"] = "bool"


def _drop_the_resample_method(document: dict[str, Any]) -> None:
    document["entries"]["source_use_max"]["resample_method"] = None


def _remove_a_setting(document: dict[str, Any]) -> None:
    del document["entries"]["ensure_feasibility"]


def _change_a_setting_dtype(document: dict[str, Any]) -> None:
    document["entries"]["ensure_feasibility"]["dtype"] = "string"


def _make_a_parameter_an_output(document: dict[str, Any]) -> None:
    document["entries"]["flow_cap_max"]["kind"] = "variable"


def _compare(
    tmp_path: Path,
    change: Callable[[dict[str, Any]], None],
    prepare: Callable[[dict[str, Any]], None] = lambda document: None,
) -> tuple[int, list[str]]:
    before = _committed()
    prepare(before)
    after = copy.deepcopy(before)
    change(after)
    before_path = tmp_path / "before.json"
    after_path = tmp_path / "after.json"
    before_path.write_text(json.dumps(before), encoding="utf-8")
    after_path.write_text(json.dumps(after), encoding="utf-8")
    result: tuple[int, list[str]] = _check().run(str(before_path), str(after_path))
    return result


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (_remove_flow_cap_max, "flow_cap_max"),
        (_change_a_lookup_dtype, "cap_method"),
        (_drop_the_resample_method, "source_use_max"),
        (_remove_a_setting, "ensure_feasibility"),
        (_change_a_setting_dtype, "ensure_feasibility"),
        (_make_a_parameter_an_output, "flow_cap_max"),
    ],
)
def test_a_narrowing_bump_is_refused(
    tmp_path: Path, change: Callable[[dict[str, Any]], None], named: str
) -> None:
    # Act
    exit_code, blocking = _compare(tmp_path, change)

    # Assert
    assert exit_code == 1
    assert len(blocking) == 1
    assert named in blocking[0]


def test_a_parameter_losing_series_capability_is_refused(tmp_path: Path) -> None:
    def lose_series(document: dict[str, Any]) -> None:
        document["entries"]["cost_flow_out"]["series"] = False

    exit_code, blocking = _compare(tmp_path, lose_series)

    assert exit_code == 1
    assert "cost_flow_out" in blocking[0]


def test_a_parameter_whose_recorded_dtype_changes_is_refused(tmp_path: Path) -> None:
    def record_a_dtype(document: dict[str, Any]) -> None:
        document["entries"]["flow_cap_max"]["dtype"] = "float"

    def change_the_dtype(document: dict[str, Any]) -> None:
        document["entries"]["flow_cap_max"]["dtype"] = "string"

    exit_code, blocking = _compare(tmp_path, change_the_dtype, prepare=record_a_dtype)

    assert exit_code == 1
    assert len(blocking) == 1
    assert "DTYPE" in blocking[0]
    assert "flow_cap_max" in blocking[0]


def test_an_output_losing_series_does_not_block(tmp_path: Path) -> None:
    def give_series(document: dict[str, Any]) -> None:
        document["entries"]["flow_cap"]["series"] = True

    def lose_series(document: dict[str, Any]) -> None:
        document["entries"]["flow_cap"]["series"] = False

    exit_code, blocking = _compare(tmp_path, lose_series, prepare=give_series)

    assert (exit_code, blocking) == (0, [])


def test_a_widening_bump_passes(tmp_path: Path) -> None:
    def widen(document: dict[str, Any]) -> None:
        document["entries"]["mode"]["one_of"].append("operate")
        document["entries"]["lifetime"]["series"] = True
        del document["entries"]["flow_cap"]

    exit_code, blocking = _compare(tmp_path, widen)

    assert (exit_code, blocking) == (0, [])


def test_an_unknown_token_in_the_candidate_is_refused(tmp_path: Path) -> None:
    def unknown(document: dict[str, Any]) -> None:
        document["entries"]["base_tech"]["kind"] = "constraint_group"

    with pytest.raises(ValueError, match="constraint_group"):
        _compare(tmp_path, unknown)


def test_an_unreachable_baseline_fails_only_when_one_is_required(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    check = _check()
    monkeypatch.setattr(check, "BASE_REF", "refs/heads/no-such-ref-for-this-test")

    assert check.main([]) == 0
    assert check.main(["--require-baseline"]) == 1


def test_a_baseline_without_the_artefact_has_nothing_to_compare(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The artefact's first commit: the base ref exists but does not hold it yet.
    check = _check()
    monkeypatch.setattr(check, "BASE_REF", "HEAD")
    monkeypatch.setattr(check, "ARTEFACT", Path("backend/no-such-artefact.json"))

    assert check.main(["--require-baseline"]) == 0


def test_an_unknown_flag_is_refused() -> None:
    assert _check().main(["--require-basline"]) == 2
