"""Tests for the registry narrowing check.

The check answers one question: can a value that was valid before this bump
still be read after it? A loosening is safe and a narrowing is not, so the
direction is what gets asserted here.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


@pytest.fixture(scope="module")
def check() -> ModuleType:
    """The script is a ci_script rather than a package member, so it is reached by
    file path. Module-scoped: loading it once is enough, and importing it at module
    level would turn a missing script into a collection error rather than a test
    failure."""
    path = Path(__file__).parents[1] / "ci_scripts" / "check_registry_narrowing.py"
    spec = importlib.util.spec_from_file_location("check_registry_narrowing", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _registry(*rows: dict[str, str]) -> dict[str, Any]:
    # The current schema, so a test that means "the field existed and was absent"
    # is the default and the older schema is opted into.
    return {
        "schema_version": 5,
        "components": {"Generator": {"list_name": "generators", "attributes": list(rows)}},
    }


def _with_port_expansion(
    registry: dict[str, Any],
    *families: str,
    min_port: int = 2,
    port_pattern: str = r"(?:[2-9]|[1-9]\d+)",
    base: str | None = None,
) -> dict[str, Any]:
    registry["components"]["Generator"]["port_expansion"] = {
        "min_port": min_port,
        "port_pattern": port_pattern,
        "families": [{"name": name, "base": base or name, "input": True} for name in families],
    }
    return registry


def _with_curves(registry: dict[str, Any], **pairings: str) -> dict[str, Any]:
    registry["components"]["Generator"]["curves"] = [
        {"attribute": attribute, "x": x} for attribute, x in pairings.items()
    ]
    return registry


def _scaled_by(registry: dict[str, Any], attribute: str, capacity: str) -> dict[str, Any]:
    for row in registry["components"]["Generator"]["curves"]:
        if row["attribute"] == attribute:
            row["scaled_by"] = capacity
    return registry


def _one_sign(registry: dict[str, Any], attribute: str) -> dict[str, Any]:
    for row in registry["components"]["Generator"]["curves"]:
        if row["attribute"] == attribute:
            row["one_sign"] = True
    return registry


def _with_standard_types(registry: dict[str, Any], *names: str) -> dict[str, Any]:
    registry["standard_types"] = {"line_types": [{"name": name} for name in names]}
    return registry


def _row(
    attribute: str,
    type_: str,
    status: str = "Input (optional)",
    default: str = "0",
) -> dict[str, str]:
    return {
        "attribute": attribute,
        "type": type_,
        "unit": "MW",
        "default": default,
        "description": "",
        "status": status,
    }


def _report(
    check: ModuleType, before: dict[str, Any], after: dict[str, Any], tmp_path: Path
) -> tuple[int, list[str]]:
    paths = []
    for name, body in (("before.json", before), ("after.json", after)):
        path = tmp_path / name
        path.write_text(json.dumps(body))
        paths.append(str(path))
    result: tuple[int, list[str]] = check.run(*paths)
    return result


class TestBlocking:
    def test_a_narrowed_type_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = _report(
            check,
            _registry(_row("marginal_cost", "static or series")),
            _registry(_row("marginal_cost", "float")),
            tmp_path,
        )
        assert code == 1
        assert any(line.startswith("NARROWED") for line in blocking)

    def test_losing_the_series_shape_blocks_even_when_the_family_changes(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # `static or series` -> `int` drops the series while changing family. The
        # series is gone either way, so a stored one is dropped at import and read
        # as a solver output - the exact loss this check exists to stop.
        code, blocking = _report(
            check,
            _registry(_row("marginal_cost", "static or series")),
            _registry(_row("marginal_cost", "int")),
            tmp_path,
        )
        assert code == 1
        assert any(line.startswith("NARROWED") for line in blocking)

    def test_a_fractional_scalar_becoming_an_integer_one_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # `float` -> `int` still holds one scalar, but a stored 0.5 stops validating.
        code, blocking = _report(
            check,
            _registry(_row("committable", "float")),
            _registry(_row("committable", "int")),
            tmp_path,
        )
        assert code == 1
        assert any(line.startswith("NARROWED") for line in blocking)

    def test_a_token_the_check_does_not_know_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The next upstream bump adds a token, as this one did. The check must say
        # so and stop, not raise KeyError out of the CI step.
        code, blocking = _report(
            check,
            _registry(_row("marginal_cost", "static or series")),
            _registry(_row("marginal_cost", "static or piecewise")),
            tmp_path,
        )
        assert code == 1
        assert any("static or piecewise" in line for line in blocking)

    def test_a_removed_port_expansion_family_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # A port attribute is series-capable exactly when its base is, so losing a
        # family strips capability from efficiency2, efficiency3 and every higher
        # port at once - an unbounded set no series_fields can name.
        code, blocking = _report(
            check,
            _with_port_expansion(
                _registry(_row("efficiency", "static or series")), "bus", "efficiency"
            ),
            _with_port_expansion(_registry(_row("efficiency", "static or series")), "bus"),
            tmp_path,
        )
        assert code == 1
        assert any("efficiency" in line and line.startswith("REMOVED") for line in blocking)

    def test_a_removed_standard_type_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        # A stored Line.type naming a catalogue row that no longer exists cannot
        # resolve, so the network it belongs to stops loading.
        code, blocking = _report(
            check,
            _with_standard_types(
                _registry(_row("type", "string")), "NAYY 4x50 SE", "NAYY 4x120 SE"
            ),
            _with_standard_types(_registry(_row("type", "string")), "NAYY 4x50 SE"),
            tmp_path,
        )
        assert code == 1
        assert any("NAYY 4x120 SE" in line for line in blocking)

    def test_a_newly_required_attribute_without_a_default_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The generated model emits it as a required field, so validating any
        # network stored before the bump raises `missing` and the warehouse turns
        # that into a corrupt record for the whole network.
        code, blocking = _report(
            check,
            _registry(_row("p_nom", "float")),
            _registry(
                _row("p_nom", "float"),
                _row("foo", "float", status="Input (required)", default=""),
            ),
            tmp_path,
        )
        assert code == 1
        assert any("foo" in line for line in blocking)

    def test_an_attribute_becoming_required_without_a_default_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        code, blocking = _report(
            check,
            _registry(_row("bus", "string", status="Input (optional)")),
            _registry(_row("bus", "string", status="Input (required)", default="")),
            tmp_path,
        )
        assert code == 1
        assert any("bus" in line for line in blocking)

    def test_an_input_becoming_an_output_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        # The projection emits inputs only, so the attribute leaves the generated
        # model and a stored network holding it no longer loads. That is the same
        # loss as a removed input, so it stops the bump rather than being reported.
        code, blocking = _report(
            check,
            _registry(_row("efficiency", "float", status="Input (optional)")),
            _registry(_row("efficiency", "float", status="Output")),
            tmp_path,
        )
        assert code == 1
        assert any(line.startswith("NOW OUTPUT") for line in blocking)

    def test_a_removed_input_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = _report(
            check,
            _registry(_row("p_nom_max", "float")),
            _registry(),
            tmp_path,
        )
        assert code == 1
        assert any(line.startswith("REMOVED") for line in blocking)


class TestAChangedCurveDeclaration:
    """Curve capability is declared per attribute, so losing a declaration strips
    it from an attribute a stored network may already hold a curve on. Changing
    the x attribute is worse: the numbers stay and quietly mean something else.
    """

    def _rows(self) -> dict[str, Any]:
        return _registry(_row("marginal_cost", "static or piecewise or series"))

    def test_dropping_a_curve_declaration_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = _report(
            check,
            _with_curves(self._rows(), marginal_cost="p_pu"),
            self._rows(),
            tmp_path,
        )
        assert code == 1
        assert any("marginal_cost" in line for line in blocking)

    def test_moving_the_x_attribute_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = _report(
            check,
            _with_curves(self._rows(), marginal_cost="p_pu"),
            _with_curves(self._rows(), marginal_cost="p_nom"),
            tmp_path,
        )
        assert code == 1
        assert any("p_nom" in line and "p_pu" in line for line in blocking)

    def test_newly_requiring_one_sign_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        # A stored curve crossing zero was valid when it was written and stops
        # validating now, which is the same loss as a dropped declaration.
        # `efficiency` carries the rule in both, so the baseline is known to
        # record sign rules and its silence about marginal_cost means the rule
        # genuinely was not there.
        rows = _registry(
            _row("marginal_cost", "static or piecewise or series"),
            _row("efficiency", "static or piecewise or series"),
        )
        before = _one_sign(
            _with_curves(rows, marginal_cost="p_pu", efficiency="p_pu"), "efficiency"
        )
        after = _one_sign(
            _one_sign(
                _with_curves(
                    _registry(
                        _row("marginal_cost", "static or piecewise or series"),
                        _row("efficiency", "static or piecewise or series"),
                    ),
                    marginal_cost="p_pu",
                    efficiency="p_pu",
                ),
                "efficiency",
            ),
            "marginal_cost",
        )
        code, blocking = _report(check, before, after, tmp_path)

        assert code == 1
        assert any("one sign" in line for line in blocking)

    def test_dropping_the_one_sign_rule_is_a_loosening(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        code, reported = _report(
            check,
            _one_sign(_with_curves(self._rows(), marginal_cost="p_pu"), "marginal_cost"),
            _with_curves(self._rows(), marginal_cost="p_pu"),
            tmp_path,
        )
        assert code == 0
        assert reported == []

    def test_a_sign_rule_the_old_schema_could_not_record_is_not_a_narrowing(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The field was added to the artefact after the baseline was written, so
        # the baseline could not have recorded the rule. Blocking here would
        # refuse the very bump that introduces the field.
        before = _with_curves(_registry(_row("efficiency", "float")), efficiency="p_pu")
        before["schema_version"] = 4
        after = _one_sign(
            _with_curves(_registry(_row("efficiency", "float")), efficiency="p_pu"),
            "efficiency",
        )
        code, _ = _report(check, before, after, tmp_path)

        assert code == 0

    def test_a_sign_rule_added_to_a_curve_the_baseline_had_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The schema could record it and did not, so its absence means the rule
        # was not there. A stored curve crossing zero stops validating.
        before = _with_curves(_registry(_row("efficiency", "float")), efficiency="p_pu")
        after = _one_sign(
            _with_curves(_registry(_row("efficiency", "float")), efficiency="p_pu"),
            "efficiency",
        )
        code, blocking = _report(check, before, after, tmp_path)

        assert code == 1
        assert any("one sign" in line for line in blocking)

    def test_a_newly_declared_curve_that_keeps_one_sign_is_a_loosening(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The attribute took no curve before, so no stored curve can exist on it
        # to be broken. Gaining curve capability only adds.
        rows = _registry(
            _row("marginal_cost", "static or piecewise or series"),
            _row("efficiency", "static or piecewise or series"),
        )
        before = _one_sign(_with_curves(rows, marginal_cost="p_pu"), "marginal_cost")
        after = _one_sign(
            _one_sign(
                _with_curves(
                    _registry(
                        _row("marginal_cost", "static or piecewise or series"),
                        _row("efficiency", "static or piecewise or series"),
                    ),
                    marginal_cost="p_pu",
                    efficiency="p_pu",
                ),
                "marginal_cost",
            ),
            "efficiency",
        )
        code, _ = _report(check, before, after, tmp_path)

        assert code == 0

    def test_changing_the_capacity_a_curve_is_scaled_by_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The x attribute is unchanged, so the axis looks the same. The stored
        # coordinates are a fraction of a different capacity now, which changes
        # what every one of them means.
        code, blocking = _report(
            check,
            _scaled_by(_with_curves(self._rows(), marginal_cost="p_pu"), "marginal_cost", "e_nom"),
            _scaled_by(_with_curves(self._rows(), marginal_cost="p_pu"), "marginal_cost", "p_nom"),
            tmp_path,
        )
        assert code == 1
        assert any("e_nom" in line and "p_nom" in line for line in blocking)

    def test_declaring_a_new_curve_is_a_loosening(self, check: ModuleType, tmp_path: Path) -> None:
        code, reported = _report(
            check,
            self._rows(),
            _with_curves(self._rows(), marginal_cost="p_pu"),
            tmp_path,
        )
        assert code == 0
        assert reported == []


def _with_references(registry: dict[str, Any], *attributes: str) -> dict[str, Any]:
    registry["components"]["Generator"]["references"] = [
        {"attribute": attribute, "type": "Bus"} for attribute in attributes
    ]
    return registry


class TestAChangedReferenceDeclaration:
    """A stored network is checked against its framework's references, so a dropped
    declaration silently stops checking an attribute it was checked on."""

    def _rows(self) -> dict[str, Any]:
        return _registry(_row("bus", "string"))

    def test_dropping_a_reference_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = _report(
            check, _with_references(self._rows(), "bus"), self._rows(), tmp_path
        )
        assert code == 1
        assert any(line.startswith("REFERENCE GONE") and "bus" in line for line in blocking)

    def test_retargeting_a_reference_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        after = _with_references(self._rows(), "bus")
        after["components"]["Generator"]["references"][0]["type"] = "Carrier"

        code, blocking = _report(check, _with_references(self._rows(), "bus"), after, tmp_path)
        assert code == 1
        assert any("Carrier" in line and "Bus" in line for line in blocking)

    def test_a_dropped_port_family_target_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        before = _with_port_expansion(_registry(_row("bus", "string")), "bus")
        before["components"]["Generator"]["port_expansion"]["families"][0]["references"] = "Bus"
        after = _with_port_expansion(_registry(_row("bus", "string")), "bus")

        code, blocking = _report(check, before, after, tmp_path)
        assert code == 1
        assert any(line.startswith("REFERENCE GONE") for line in blocking)

    def test_declaring_a_new_reference_is_a_loosening(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        code, reported = _report(
            check, self._rows(), _with_references(self._rows(), "bus"), tmp_path
        )
        assert code == 0
        assert reported == []


class TestAChangedPortRule:
    """A family that keeps its name but expands differently. Nothing names the ports
    it produces, so a rule that yields fewer of them refuses a value a stored network
    already holds - `bus2` on a link, say - with nothing in `series_fields` to catch
    it."""

    def _rule(self, check: ModuleType, tmp_path: Path, **after: Any) -> tuple[int, list[str]]:
        return _report(
            check,
            _with_port_expansion(_registry(_row("efficiency", "static or series")), "efficiency"),
            _with_port_expansion(
                _registry(_row("efficiency", "static or series")), "efficiency", **after
            ),
            tmp_path,
        )

    def test_expanding_from_a_different_attribute_blocks(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        code, blocking = self._rule(check, tmp_path, base="p_nom")
        assert code == 1
        assert any("p_nom" in line for line in blocking)

    def test_dropping_the_lowest_port_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        code, blocking = self._rule(check, tmp_path, min_port=3)
        assert code == 1
        assert any("port 3" in line for line in blocking)

    def test_a_changed_port_pattern_blocks(self, check: ModuleType, tmp_path: Path) -> None:
        # Whether one regex accepts everything another did is not a question this
        # check can answer, so any change is put in front of a person.
        code, blocking = self._rule(check, tmp_path, port_pattern="[2-9]")
        assert code == 1
        assert any("[2-9]" in line for line in blocking)

    def test_adding_a_lower_port_is_a_loosening(self, check: ModuleType, tmp_path: Path) -> None:
        code, reported = self._rule(check, tmp_path, min_port=1)
        assert code == 0
        assert reported == []


class TestADefaultChange:
    def test_a_changed_default_is_reported(self, check: ModuleType, tmp_path: Path) -> None:
        # A stored network that omitted the field reads its value from the registry
        # default, so flipping the default changes what that network means.
        code, reported = _report(
            check,
            _registry(_row("p_max_pu", "float", default="1")),
            _registry(_row("p_max_pu", "float", default="0")),
            tmp_path,
        )
        assert code == 0
        assert any(line.startswith("DEFAULT") for line in reported)


class TestNoBaseline:
    def test_requiring_a_baseline_turns_a_skip_into_a_failure(
        self,
        check: ModuleType,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        # In CI a skip is the gate disabling itself. --require-baseline is what a
        # pipeline passes so an unreachable base ref fails instead.
        monkeypatch.setattr(check, "_artefact_at", lambda ref: None)
        assert check.main(["--require-baseline"]) == 1
        assert "nothing to compare" in capsys.readouterr().out

    def test_an_unreadable_baseline_is_reported_not_passed(
        self,
        check: ModuleType,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        # A shallow CI checkout has no base ref. Saying nothing narrowed would be
        # a verdict the check never reached, so it says it could not compare.
        monkeypatch.setattr(check, "_artefact_at", lambda ref: None)
        assert check.main([]) == 0
        printed = capsys.readouterr().out
        assert "nothing to compare" in printed
        assert "No narrowing" not in printed


class TestArguments:
    def test_a_misspelt_flag_is_refused(
        self,
        check: ModuleType,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        # Silently ignored, a typo in the CI step's flag turns the gate off and the
        # build still goes green - the one failure this gate cannot report on itself.
        monkeypatch.setattr(check, "_artefact_at", lambda ref: None)
        assert check.main(["--require-baselines"]) == 2
        assert "--require-baselines" in capsys.readouterr().out

    def test_one_path_is_refused(
        self, check: ModuleType, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert check.main(["only-one.json"]) == 2
        assert "two artefact files" in capsys.readouterr().out


class TestReportedButNotBlocking:
    def test_a_loosened_type_passes(self, check: ModuleType, tmp_path: Path) -> None:
        code, reported = _report(
            check,
            _registry(_row("marginal_cost", "static or series")),
            _registry(_row("marginal_cost", "static or piecewise or series")),
            tmp_path,
        )
        assert code == 0
        assert reported == []

    def test_a_float_widening_to_static_or_series_passes(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        code, _ = _report(
            check,
            _registry(_row("phase_shift", "float")),
            _registry(_row("phase_shift", "static or series")),
            tmp_path,
        )
        assert code == 0

    def test_a_numeric_widening_is_not_a_narrowing(self, check: ModuleType, tmp_path: Path) -> None:
        # `int` -> `float` widens the value domain. Both hold a single scalar, so
        # nothing a stored network holds becomes unreadable.
        code, reported = _report(
            check,
            _registry(_row("committable", "int")),
            _registry(_row("committable", "float")),
            tmp_path,
        )
        assert code == 0
        assert reported == []

    def test_a_removed_output_is_reported_rather_than_blocking(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # An output is never a field on the generated model, so no stored network can
        # hold one as a field and none stops validating. A stored result keyed on it
        # validates too, because a framework that no longer declares an attribute has
        # no opinion about it - the result simply stops being reported.
        code, reported = _report(
            check,
            _registry(_row("p", "series", status="Output")),
            _registry(),
            tmp_path,
        )
        assert code == 0
        assert any("Generator.p" in line for line in reported)

    def test_reverting_the_piecewise_token_is_not_a_narrowing(
        self, check: ModuleType, tmp_path: Path
    ) -> None:
        # The token says nothing about curves, so reverting it loses no curve
        # capability - that is declared in `curves` and guarded separately.
        code, reported = _report(
            check,
            _registry(_row("marginal_cost", "static or piecewise or series")),
            _registry(_row("marginal_cost", "static or series")),
            tmp_path,
        )
        assert code == 0
        assert reported == []

    def test_an_unchanged_registry_passes(self, check: ModuleType, tmp_path: Path) -> None:
        registry = _registry(_row("p_nom", "float"))
        code, reported = _report(check, registry, registry, tmp_path)
        assert code == 0
        assert reported == []
