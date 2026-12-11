from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from tz_ps_pypsa.registry import attribute_groups, type_display
from tz_ps_pypsa.registry.vocabulary import FieldType


def _load_generator() -> ModuleType:
    # Not registered in sys.modules: libs/tz_ps_pypsa/tests/test_pydantic_models.py
    # registers this name, and both suites run in one session.
    path = Path(__file__).parents[1] / "ci_scripts" / "generate_pydantic_models.py"
    spec = importlib.util.spec_from_file_location("generate_pydantic_models", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gen = _load_generator()


def _committed_registry() -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads(gen.REGISTRY_DEFAULT.read_text(encoding="utf-8"))
    return loaded


def test_the_committed_models_match_the_generator() -> None:
    # No CI job runs `make models-check`, so this is what makes drift fail.
    assert gen.main(["--check"]) == 0


def test_a_base_field_the_stub_does_not_name_stops_generation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(gen, "_INHERITED_FIELD_ANNOTATIONS", {})

    with pytest.raises(ValueError, match="unmapped"):
        gen.build(_committed_registry(), allowed={})


def test_an_attribute_with_no_group_stops_generation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delitem(attribute_groups.GROUP_BY_NAME, "p_nom")

    with pytest.raises(ValueError, match=r"Generator\.p_nom: no attribute group"):
        gen.build(_committed_registry(), allowed={})


def test_a_type_with_no_display_stops_generation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delitem(type_display.DISPLAY_BY_URL_TOKEN, "stores")

    with pytest.raises(ValueError, match=r"Store: no display for 'stores'"):
        gen.build(_committed_registry(), allowed={})


def test_allowed_values_for_an_input_the_registry_does_not_declare_stop_generation() -> None:
    # Arrange
    allowed = {("GlobalConstraint", "sense"): ("<=",), ("GlobalConstraint", "snese"): ("<=",)}

    # Act / Assert
    with pytest.raises(ValueError, match=r"\('GlobalConstraint', 'snese'\)"):
        gen.build(_committed_registry(), allowed=allowed)


def test_a_scaling_capacity_with_no_switch_stops_generation() -> None:
    registry = _committed_registry()
    store = registry["components"]["Store"]
    store["attributes"] = [
        held for held in store["attributes"] if held["attribute"] != "e_nom_extendable"
    ]

    with pytest.raises(ValueError, match="e_nom_extendable.*frees a curve's capacity"):
        gen.build(registry, allowed={})


@pytest.mark.parametrize("name", ["a.b", "a+b"])
def test_a_family_name_with_a_regex_character_is_matched_literally(name: str) -> None:
    family = {"name": name, "base": "base", "input": False}

    literal = gen._port_family_literal("Stub", family, {"port_pattern": r"\d", "min_port": 2})
    pattern = re.search(r"pattern=(.+?), members=", literal)
    assert pattern is not None
    compiled = re.compile(eval(pattern.group(1)))  # noqa: S307

    assert compiled.match(f"{name}2")
    assert not compiled.match("axb2")
    assert not compiled.match("aab2")


def _link_inputs_without_name() -> list[Any]:
    link = _committed_registry()["components"]["Link"]
    return [
        attr for attr in gen.parse_attributes("Link", link) if attr.is_input and attr.name != "name"
    ]


def test_a_type_with_no_name_input_stops_generation() -> None:
    with pytest.raises(ValueError, match="'name'"):
        gen._init_stub_lines("Link", _link_inputs_without_name(), [])


def test_a_map_entry_no_base_field_declares_stops_generation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        gen, "_INHERITED_FIELD_ANNOTATIONS", {**gen._INHERITED_FIELD_ANNOTATIONS, "gone": "int"}
    )

    with pytest.raises(ValueError, match="gone"):
        gen.build(_committed_registry(), allowed={})


_NAMES_A_COMPONENT = re.compile(r"^bus\d*$|^carrier$")


def _served_components() -> dict[str, list[Any]]:
    components = _committed_registry()["components"]
    served = {stem: gen.parse_attributes(stem, component) for stem, component in components.items()}
    return {stem: attrs for stem, attrs in served.items() if any(a.is_input for a in attrs)}


def test_every_bus_and_carrier_input_declares_a_reference() -> None:
    # Arrange
    candidates = [
        (stem, attr.name)
        for stem, attributes in _served_components().items()
        for attr in attributes
        if attr.is_input and attr.type is FieldType.STRING and _NAMES_A_COMPONENT.match(attr.name)
    ]

    # Act
    missing = [
        candidate for candidate in candidates if gen.find_field_reference(*candidate) is None
    ]

    # Assert
    assert len(candidates) > 20
    assert missing == []


def test_every_bus_port_family_declares_a_reference() -> None:
    # Arrange
    components = _committed_registry()["components"]
    candidates = [
        (stem, family["name"])
        for stem, component in components.items()
        for family in (component.get("port_expansion") or {}).get("families", ())
        if family["input"] and _NAMES_A_COMPONENT.match(family["name"])
    ]

    # Act
    missing = [
        candidate for candidate in candidates if gen.find_port_family_reference(*candidate) is None
    ]

    # Assert
    assert len(candidates) == 2
    assert missing == []


def test_every_reference_names_a_type_and_field_the_registry_declares() -> None:
    # Arrange
    served = _served_components()
    entries = [*gen.FIELD_REFERENCES.items(), *gen.PORT_FAMILY_REFERENCES.items()]

    # Act
    unknown = [
        (key, reference)
        for key, reference in entries
        if not set(reference.component_types) <= set(served)
        or (reference.component_type is not None and reference.component_type not in served)
        or (
            reference.type_from_field is not None
            and reference.type_from_field not in {attr.name for attr in served[key[0]]}
        )
    ]

    # Assert
    assert unknown == []
