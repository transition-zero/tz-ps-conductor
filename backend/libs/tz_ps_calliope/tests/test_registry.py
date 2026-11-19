from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from tz_ps_calliope.math_yaml import (
    MathContentError,
    hash_math_content,
    load_calliope_yaml,
)
from tz_ps_calliope.registry import (
    EntryKind,
    RegistryParseError,
    load_registry,
    parse_registry,
    read_registry_version,
)
from tz_ps_expressions import find_built_in, find_measure

requires_calliope = pytest.mark.skipif(
    importlib.util.find_spec("calliope") is None, reason="calliope runtime required"
)

_ARTEFACT = Path(__file__).parents[1] / "src" / "tz_ps_calliope" / "registry" / "calliope.gen.json"

_BUILTIN_MATH_FILES = {"base", "operate", "milp", "spores", "storage_inter_cluster"}


def _read_artefact() -> dict[str, Any]:
    document: dict[str, Any] = json.loads(_ARTEFACT.read_text(encoding="utf-8"))
    return document


def test_every_entry_kind_parses() -> None:
    # Act
    registry = load_registry()

    # Assert
    kinds = {entry.kind for entry in registry.entries.values()}
    assert kinds == set(EntryKind)
    flow_cap_max = registry.entries["flow_cap_max"]
    assert flow_cap_max.kind is EntryKind.PARAMETER
    assert flow_cap_max.title == "Maximum rated flow capacity."
    assert flow_cap_max.unit == "power."
    assert flow_cap_max.default == "Infinity"
    assert registry.entries["bigM"].default == 1e6
    assert registry.entries["cost_flow_cap"].default == 0
    assert read_registry_version() == "0.7.0"


def test_a_parameter_with_no_title_or_unit_reads_as_none() -> None:
    registry = load_registry()

    assert registry.entries["spores_slack"].title is None
    assert registry.entries["timestep_cluster"].unit is None


@pytest.mark.parametrize(
    ("field", "token"),
    [("kind", "constraint_group"), ("dtype", "complex")],
)
def test_an_unknown_kind_or_dtype_fails_to_load(field: str, token: str) -> None:
    # Arrange
    document = copy.deepcopy(_read_artefact())
    document["entries"]["base_tech"][field] = token

    # Act / Assert
    with pytest.raises(RegistryParseError, match=rf"'base_tech'.*'{token}'"):
        parse_registry(document)


def test_an_entry_missing_a_key_fails_to_load() -> None:
    document = copy.deepcopy(_read_artefact())
    del document["entries"]["base_tech"]["foreach"]

    with pytest.raises(RegistryParseError, match=r"'base_tech'.*'foreach'"):
        parse_registry(document)


@pytest.mark.parametrize("series", ["false", 0, None])
def test_a_series_flag_that_is_not_a_boolean_fails_to_load(series: object) -> None:
    document = copy.deepcopy(_read_artefact())
    document["entries"]["base_tech"]["series"] = series

    with pytest.raises(RegistryParseError, match=r"'base_tech'.*series"):
        parse_registry(document)


def test_an_unknown_schema_version_fails_to_load() -> None:
    document = copy.deepcopy(_read_artefact())
    document["schema_version"] = 2

    with pytest.raises(RegistryParseError, match="schema_version"):
        parse_registry(document)


def test_every_output_records_its_foreach() -> None:
    # Act
    registry = load_registry()

    # Assert
    outputs = {EntryKind.VARIABLE, EntryKind.GLOBAL_EXPRESSION, EntryKind.POSTPROCESSED}
    without = [
        entry.name
        for entry in registry.entries.values()
        if entry.kind in outputs and not entry.foreach
    ]
    # The one output Calliope declares with no foreach: a single number per solve.
    assert without == ["spores_baseline_cost_tracked"]
    assert registry.entries["flow_cap"].foreach == ("nodes", "techs", "carriers")
    assert registry.entries["flow_cap"].math_file == "base"
    # milp declares purchased_units as a variable; operate declares it as a parameter
    # for operate mode only, which Conductor does not run.
    assert registry.entries["purchased_units"].kind is EntryKind.VARIABLE
    assert set(registry.math_files) == _BUILTIN_MATH_FILES
    assert registry.math_files["base"].dimensions == (
        "carriers",
        "costs",
        "nodes",
        "techs",
        "timesteps",
        "clusters",
        "datesteps",
    )
    assert registry.math_files["milp"].dimensions == ()


@pytest.mark.parametrize(
    ("measure", "source"),
    [
        ("optimal_capacity", "flow_cap"),
        ("supply", "flow_out"),
        ("withdrawal", "flow_in"),
        ("capex", "cost"),
        ("opex", "cost"),
        ("capacity_factor", "capacity_factor"),
    ],
)
def test_a_measure_on_calliope_is_in_the_unit_the_registry_gives_its_source(
    measure: str, source: str
) -> None:
    # Arrange
    declared = find_measure(measure) or find_built_in(measure)
    assert declared is not None

    # Act
    unit = declared.get_unit("calliope")

    # Assert
    assert unit == load_registry().entries[source].unit


def test_the_four_global_settings_are_declared_as_settings() -> None:
    # Act
    registry = load_registry()

    # Assert
    settings = {
        name: entry for name, entry in registry.entries.items() if entry.kind is EntryKind.SETTING
    }
    assert set(settings) == {"mode", "ensure_feasibility", "objective", "math"}
    assert settings["mode"].one_of == ("base",)
    assert settings["mode"].default == "base"
    assert settings["ensure_feasibility"].default is False
    assert settings["objective"].default == "min_cost_optimisation"
    assert settings["math"].default is None
    assert all(entry.math_file is None for entry in settings.values())


def test_series_capability_follows_resample_method() -> None:
    # Act
    registry = load_registry()

    # Assert
    series = {name for name, entry in registry.entries.items() if entry.series}
    assert {"source_use_max", "sink_use_equals", "cost_flow_out", "distance"} <= series
    # Both carry a resample_method, but no timestep expression reads them.
    assert "lifetime" not in series
    assert "available_area" not in series
    for name in series:
        entry = registry.entries[name]
        assert entry.kind is EntryKind.PARAMETER, name
        assert entry.resample_method is not None, name
    assert not any(
        entry.series for entry in registry.entries.values() if entry.kind is EntryKind.LOOKUP
    )


def test_the_series_capable_parameters_are_the_expected_set() -> None:
    # The narrowing check refuses taking series capability away, so this set must only
    # change on purpose.
    # Arrange
    expected = {
        "cost_export",
        "cost_flow_in",
        "cost_flow_out",
        "cost_source_use",
        "distance",
        "flow_in_eff",
        "flow_in_eff_per_distance",
        "flow_out_eff",
        "flow_out_eff_per_distance",
        "flow_out_min_relative",
        "flow_out_parasitic_eff",
        "sink_use_equals",
        "sink_use_max",
        "sink_use_min",
        "source_eff",
        "source_use_equals",
        "source_use_max",
        "source_use_min",
        "storage_discharge_depth",
        "storage_loss",
        "timestep_resolution",
        "timestep_weights",
    }

    # Act
    registry = load_registry()

    # Assert
    series = {name for name, entry in registry.entries.items() if entry.series}
    assert series == expected


@requires_calliope
def test_the_recorded_builtin_hashes_match_the_installed_calliope() -> None:
    # Arrange
    import calliope

    math_dir = Path(calliope.__file__).parent / "math"

    # Act
    registry = load_registry()

    # Assert
    for name, math_file in registry.math_files.items():
        content = load_calliope_yaml((math_dir / f"{name}.yaml").read_text(encoding="utf-8"))
        assert math_file.sha256 == hash_math_content(content), name


@requires_calliope
def test_the_loader_reads_the_maths_as_calliope_does() -> None:
    # Calliope reads YAML 1.2 through ruamel; PyPSA-style YAML 1.1 reads `1e6` as a string.
    import calliope
    from ruamel.yaml import YAML

    math_dir = Path(calliope.__file__).parent / "math"
    for name in sorted(_BUILTIN_MATH_FILES):
        text = (math_dir / f"{name}.yaml").read_text(encoding="utf-8")
        assert hash_math_content(load_calliope_yaml(text)) == hash_math_content(
            YAML(typ="safe").load(text)
        ), name


@requires_calliope
@pytest.mark.parametrize(
    "scalar",
    ["1e6", "-1e6", ".inf", "-.inf", ".NaN", "0.5", "1.", "012", "0o12", "0x1F", "1_000"]
    + ["on", "yes", "True", "false", "~", "1:20", "2020-01-01"],
)
def test_the_loader_resolves_a_scalar_as_calliope_does(scalar: str) -> None:
    from ruamel.yaml import YAML

    ours = load_calliope_yaml(f"a: {scalar}")["a"]
    theirs = YAML(typ="safe").load(f"a: {scalar}")["a"]

    assert (type(ours), repr(ours)) == (type(theirs), repr(theirs))


def test_a_dotted_key_hashes_as_the_nested_mapping_calliope_expands_it_to() -> None:
    dotted = {"variables": {"flow_cap.active": False, "flow_cap": {"title": "x"}}}
    nested = {"variables": {"flow_cap": {"title": "x", "active": False}}}

    assert hash_math_content(dotted) == hash_math_content(nested)


@pytest.mark.parametrize(
    "text",
    ["a: 1\na: 2\n", "outer:\n  inner: 1\n  inner: 2\n", "- x: 1\n  x: 2\n"],
)
def test_a_repeated_mapping_key_is_refused_at_any_depth(text: str) -> None:
    with pytest.raises(yaml.constructor.ConstructorError, match=r"duplicate key '(a|inner|x)'"):
        load_calliope_yaml(text)


@pytest.mark.parametrize(
    "text",
    ["[" * 5000 + "]" * 5000, "a:\n" + "".join(f"{' ' * i}b:\n" for i in range(1, 2000))],
    ids=["sequences", "mappings"],
)
def test_a_document_nested_too_deeply_is_refused_as_a_yaml_error(text: str) -> None:
    with pytest.raises(yaml.YAMLError, match="nested too deeply"):
        load_calliope_yaml(text)


def test_a_dotted_key_through_a_scalar_is_refused() -> None:
    with pytest.raises(MathContentError, match=r"'a\.b'.*'a'"):
        hash_math_content({"a": 1, "a.b": 2})


def test_a_dotted_key_through_null_or_a_missing_key_is_expanded() -> None:
    assert hash_math_content({"a": None, "a.b": 2}) == hash_math_content({"a": {"b": 2}})


@requires_calliope
def test_operate_as_calliope_loads_it_matches_its_registry_hash() -> None:
    import calliope
    from calliope.io import read_rich_yaml

    loaded = read_rich_yaml(Path(calliope.__file__).parent / "math" / "operate.yaml")

    assert hash_math_content(loaded) == load_registry().math_files["operate"].sha256
