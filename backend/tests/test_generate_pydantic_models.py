from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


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
        gen.build(_committed_registry())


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
        gen.build(_committed_registry())
