"""The PyPSA registry generator's guards: the port-expansion rule and the version pins.

PyPSA grows extra ports per network instance - `bus2`, `efficiency2` - from a rule
in code rather than a row in `component_attrs`. The registry generator only reads
those CSVs, so the rule has to be declared alongside it. These tests are what stop
the declaration drifting from what PyPSA actually does.

Two pypsa pins also exist and Dependabot bumps them independently: the one the
artefact is generated from, and the one the solver runs against. Nothing compared
them, so they could drift apart silently.
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REGISTRY = (
    Path(__file__).resolve().parents[1]
    / "libs"
    / "tz_ps_pypsa"
    / "src"
    / "tz_ps_pypsa"
    / "registry"
    / "pypsa.gen.json"
)


@pytest.fixture(scope="module")
def components() -> dict[str, Any]:
    registry: dict[str, Any] = json.loads(REGISTRY.read_text(encoding="utf-8"))
    loaded: dict[str, Any] = registry["components"]
    return loaded


def _expansion(components: dict[str, Any], name: str) -> dict[str, Any]:
    declared: dict[str, Any] | None = components[name].get("port_expansion")
    assert declared is not None, f"{name} declares no port_expansion"
    return declared


def _base_of(expansion: dict[str, Any], family: str) -> str:
    base: str = next(f["base"] for f in expansion["families"] if f["name"] == family)
    return base


def test_a_multi_port_component_declares_its_expansion_rule(components: dict[str, Any]) -> None:
    expansion = _expansion(components, "Link")

    assert {f["name"] for f in expansion["families"]} == {
        "bus",
        "efficiency",
        "delay",
        "cyclic_delay",
        "p",
    }
    assert expansion["min_port"] == 2
    # p is the per-port power series the solver writes back, so the input
    # projections skip it exactly as they skip p0 and p1.
    assert {f["name"]: f["input"] for f in expansion["families"]}["p"] is False


def test_the_declaration_is_per_component_type(components: dict[str, Any]) -> None:
    link = _expansion(components, "Link")
    process = _expansion(components, "Process")

    # The quirk this exists to absorb: Link's coefficient base carries no suffix
    # because Link declares it unsuffixed, Process's does because it does not.
    assert _base_of(link, "efficiency") == "efficiency"
    assert _base_of(process, "rate") == "rate1"
    assert _base_of(link, "bus") == "bus1"
    assert _base_of(process, "bus") == "bus1"
    assert _base_of(link, "delay") == "delay"
    assert _base_of(process, "delay") == "delay1"


def test_a_single_port_component_declares_no_expansion(components: dict[str, Any]) -> None:
    assert "port_expansion" not in components["Generator"]
    assert "port_expansion" not in components["Load"]


def test_the_declared_rule_matches_the_pypsa_it_was_built_from(
    components: dict[str, Any],
) -> None:
    # The declaration is hand-written, because the rule lives in PyPSA's Python
    # and the generator only reads its CSVs. This is what keeps it honest.
    from pypsa.components._types.links import Links
    from pypsa.components._types.processes import Processes
    from pypsa.constants import RE_PORTS_GE_2

    for name, component_class in (("Link", Links), ("Process", Processes)):
        expansion = _expansion(components, name)
        # _coefficient_attr is a property, so the value comes from its getter
        # rather than the class attribute. vars() keeps this untyped, which is
        # the point: these are PyPSA internals, not a contract.
        coefficient = vars(component_class)["_coefficient_attr"].fget(component_class)
        assert coefficient in {f["name"] for f in expansion["families"]}

        for family in expansion["families"]:
            unsuffixed = family["name"] in component_class._unsuffixed_attrs
            expected = family["name"] if unsuffixed else f"{family['name']}1"
            assert family["base"] == expected, f"{name}.{family['name']}"

        assert RE_PORTS_GE_2.match(f"bus{expansion['min_port']}")
        assert not RE_PORTS_GE_2.match(f"bus{expansion['min_port'] - 1}")


def test_every_multi_port_component_pypsa_declares_is_covered(
    components: dict[str, Any],
) -> None:
    # PyPSA marks these with a mixin. The declaration is keyed by hand, so a
    # third multi-port type would otherwise be emitted with extras forbidden and
    # every bus2 on it refused.
    from pypsa.components._types.mixin.multiports import _Multiport

    # The class name lowercased is the registry's list_name, so this needs no
    # guess at how a component pluralises.
    upstream = {cls.__name__.lower() for cls in _Multiport.__subclasses__()}
    declared = {c["list_name"] for c in components.values() if "port_expansion" in c}

    assert upstream == declared


def test_the_declared_numbering_matches_pypsas(components: dict[str, Any]) -> None:
    # PORT_PATTERN is transcribed from RE_PORTS_GE_2, which the generator never
    # reads. Only the two ends were pinned before, so a change to the numbering
    # itself - an upper bound, or leading zeros - would have gone unnoticed.
    import re as _re

    from pypsa.constants import RE_PORTS_GE_2

    ours = _re.compile(f"^bus{_expansion(components, 'Link')['port_pattern']}$")
    for candidate in ("bus1", "bus2", "bus9", "bus02", "bus10", "bus1000", "bus1x", "bus", "bus-1"):
        assert bool(ours.match(candidate)) is bool(RE_PORTS_GE_2.match(candidate)), candidate


_SCRIPT = Path(__file__).parents[1] / "ci_scripts" / "generate_registry.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_registry", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


generator = _load()


def _write(path: Path, body: str) -> Path:
    path.write_text(body, encoding="utf-8")
    return path


class TestTheRuntimePin:
    def test_the_exact_pypsa_pin_is_read_from_the_solver(self, tmp_path: Path) -> None:
        pyproject = _write(
            tmp_path / "pyproject.toml",
            '[project]\nname = "x"\n'
            'dependencies = ["tz-ps-models", "pypsa==1.2.4", "xarray>=2023.1"]\n',
        )
        assert generator.pinned_runtime_version(pyproject) == "1.2.4"

    def test_a_missing_pin_is_refused_rather_than_assumed(self, tmp_path: Path) -> None:
        # A lower bound is not a pin: the artefact is generated from an exact version,
        # so comparing it against a range would compare against nothing.
        pyproject = _write(
            tmp_path / "pyproject.toml",
            '[project]\nname = "x"\ndependencies = ["pypsa>=1.2.4"]\n',
        )
        with pytest.raises(generator.RegistryError, match="pypsa=="):
            generator.pinned_runtime_version(pyproject)


class TestTheSkewCheck:
    def test_matching_versions_pass(self, capsys: pytest.CaptureFixture[str]) -> None:
        assert generator.check_runtime_skew("1.2.4", "1.2.4") == 0

    def test_a_mismatch_fails_and_names_both_versions(
        self, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert generator.check_runtime_skew("1.2.4", "1.3.0") == 1
        reported = capsys.readouterr().out
        assert "1.2.4" in reported and "1.3.0" in reported


class TestTheDriftCheck:
    """A vendored artefact with no drift check is a file that quietly stops matching
    its source. These cover the check itself, not the registry data it compares.
    """

    def test_a_hand_edited_artefact_fails_the_check(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        edited = _write(
            tmp_path / "pypsa.gen.json", '{"generated": true, "and then": "edited by hand"}\n'
        )
        monkeypatch.setattr(generator, "OUTPUT", edited)

        assert generator.check('{"generated": true}\n', "1.2.4") == 1
        assert "out of date" in capsys.readouterr().out

    def test_a_missing_artefact_fails_the_check(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        monkeypatch.setattr(generator, "OUTPUT", tmp_path / "absent.json")

        assert generator.check('{"generated": true}\n', "1.2.4") == 1
        assert "out of date" in capsys.readouterr().out

    def test_a_matching_artefact_passes(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Without this the two above would also pass against a check that never
        # reports success, which is the same blind spot from the other side.
        body = '{"generated": true}\n'
        monkeypatch.setattr(generator, "OUTPUT", _write(tmp_path / "pypsa.gen.json", body))

        assert generator.check(body, "1.2.4") == 0

    def test_the_drift_check_runs_in_ci(self) -> None:
        import yaml

        workflow = Path(__file__).parents[2] / ".github" / "workflows" / "backend.yml"
        jobs = yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"]

        job = jobs.get("pypsa-registry-drift")
        assert job is not None, "no pypsa-registry-drift job in backend.yml"
        assert any("registry-check" in str(step.get("run", "")) for step in job["steps"])
        # Declared is not the same as reachable: a job-level `if` can switch it off
        # while leaving everything above this line true.
        assert "if" not in job, "the drift job is declared but conditionally disabled"


class TestTheRepositoryItself:
    def test_the_shipped_artefact_and_the_solver_runtime_agree(self) -> None:
        # The scenario this whole module exists for, asserted against the real files
        # rather than fixtures: if these two ever diverge, this is what says so.
        backend = Path(__file__).parents[1]
        artefact = generator.artefact_version(generator.OUTPUT)
        runtime = generator.pinned_runtime_version(
            backend / "libs" / "tz_ps_solver_pypsa" / "pyproject.toml"
        )
        assert artefact == runtime

    def test_the_artefact_records_the_version_it_was_generated_from(self) -> None:
        assert generator.artefact_version(generator.OUTPUT) == generator.pinned_pypsa_version(
            generator.PYPROJECT
        )

    def test_the_registry_group_pin_is_a_real_toml_pin(self) -> None:
        with generator.PYPROJECT.open("rb") as stream:
            data = tomllib.load(stream)
        assert "pypsa==" in " ".join(data["dependency-groups"]["registry"])


class TestTheStandardTypeCatalogues:
    """PyPSA ships catalogues of standard line and transformer types. An import
    compares a file's type rows against them to tell a standard row from one somebody
    added, and only the ones that differ are worth keeping. They were reachable only by
    constructing a live pypsa network, which is the last thing tying the read path to
    that runtime.
    """

    def test_the_artefact_carries_every_catalogue_pypsa_ships(self) -> None:
        """The generator's list of catalogues is a declaration, not something it reads.

        PyPSA names its standard-type components in Python; components.csv carries no
        flag for them, and the raw file host the generator fetches from cannot list a
        directory. So the generator hardcodes which tables to fetch. This is what stops
        that list drifting: a version adding a third catalogue fails here rather than
        leaving it out of the artefact, where classify_types would then read every row
        of that type as one somebody added.
        """
        import pypsa

        registry = json.loads(generator.OUTPUT.read_text(encoding="utf-8"))
        components = registry["components"]
        shipped = pypsa.Network().standard_type_components

        undescribed = sorted(shipped - set(components))
        assert not undescribed, f"the artefact does not describe {undescribed}; regenerate it"
        assert set(registry["standard_types"]) == {
            components[name]["list_name"] for name in shipped
        }

    def test_the_import_pass_names_the_same_components(self) -> None:
        """`STANDARD_TYPE_COMPONENTS` is the same knowledge written down a second time.

        It decides which groups say nothing about what a file holds, and which type
        rows an import compares against a catalogue. Derived from a hardcoded pair, it
        drifts the way the generator's list does, so it is checked the same way.
        """
        import pypsa
        from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

        assert set(STANDARD_TYPE_COMPONENTS) == pypsa.Network().standard_type_components

    def test_the_catalogues_hold_rows(self) -> None:
        import json

        registry = json.loads(generator.OUTPUT.read_text(encoding="utf-8"))

        assert len(registry["standard_types"]["line_types"]) > 1
        assert len(registry["standard_types"]["transformer_types"]) > 1

    def test_a_row_is_keyed_by_name(self) -> None:
        # classify_types looks a type up by the name a file references, so the name has
        # to survive into the artefact rather than being a positional column.
        import json

        registry = json.loads(generator.OUTPUT.read_text(encoding="utf-8"))
        first = registry["standard_types"]["line_types"][0]

        assert "name" in first

    def test_they_match_what_the_pinned_pypsa_ships(self) -> None:
        """Value for value, not just row for row.

        The artefact stores the upstream CSV verbatim, and the framework fills a blank
        cell with the attribute's declared default when it reads the same file. Counting
        rows would not have caught that: two catalogues of the same length disagreed on
        one column, and every row carrying a blank there read as edited.
        """
        import pandas as pd
        import pypsa
        from tz_ps_pypsa.registry import standard_type_table

        registry = json.loads(generator.OUTPUT.read_text(encoding="utf-8"))
        shipped = pypsa.Network()
        for component_type in sorted(shipped.standard_type_components):
            live = getattr(shipped, registry["components"][component_type]["list_name"])
            vendored = standard_type_table(component_type)
            assert set(vendored.index) == set(live.index), component_type
            for name in live.index:
                for column in live.columns:
                    ours, theirs = vendored.loc[name, column], live.loc[name, column]
                    if pd.isna(ours) and pd.isna(theirs):
                        continue
                    assert ours == theirs, f"{component_type}.{name}.{column}"
