from __future__ import annotations

import importlib.util
import json
import shutil
import sys
from collections.abc import Iterator
from functools import cache
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND, REPOSITORY

_SCRIPT = BACKEND / "ci_scripts" / "generate_sienna_registry.py"

_MODELLED = {
    "ACBus",
    "Arc",
    "Line",
    "TwoWindingTransformer",
    "TransformerCircuit",
    "Area",
    "LoadZone",
    "PowerLoad",
    "ThermalStandard",
    "RenewableDispatch",
    "RenewableNonDispatch",
    "HydroDispatch",
    "EnergyReservoirStorage",
}


@cache
def _generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_sienna_registry", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _committed() -> dict[str, Any]:
    document: dict[str, Any] = json.loads(_generator().OUTPUT.read_text(encoding="utf-8"))
    return document


def _iterate_references(node: Any) -> Iterator[str]:
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref":
                yield value
            elif key == "mapping" and isinstance(value, dict):
                yield from value.values()
            else:
                yield from _iterate_references(value)
    elif isinstance(node, list):
        for value in node:
            yield from _iterate_references(value)


def test_regenerating_from_the_pinned_schemas_reproduces_the_artefact() -> None:
    # Arrange
    generator = _generator()

    # Act
    generated = generator.render(generator.build_registry(generator.SCHEMAS_ASSET))

    # Assert
    assert generated == generator.OUTPUT.read_text(encoding="utf-8")


def test_an_asset_that_does_not_match_its_checksum_is_refused(tmp_path: Path) -> None:
    # Arrange
    generator = _generator()
    asset = tmp_path / generator.SCHEMAS_ASSET.name
    asset.write_bytes(generator.SCHEMAS_ASSET.read_bytes() + b"\0")
    checksum = generator.SCHEMAS_ASSET.with_name(generator.SCHEMAS_ASSET.name + ".sha256")
    shutil.copy(checksum, tmp_path)

    # Act / Assert
    with pytest.raises(generator.RegistryError, match="SHA-256"):
        generator.build_registry(asset)


def test_the_artefact_describes_thirteen_types_in_full_and_every_other_types_references() -> None:
    # Arrange
    generator = _generator()
    indexed = generator.list_groups(generator.read_schema_files(generator.SCHEMAS_ASSET))

    # Act
    registry = _committed()

    # Assert: the thirteen in full, with their units attributes
    modelled = registry["modelled_types"]
    assert set(modelled) == _MODELLED
    thermal = modelled["ThermalStandard"]["schema"]["properties"]
    assert thermal["active_power"]["x-unit-discriminator"] == "power_units"
    assert thermal["active_power"]["x-units"] == {"NATURAL_UNITS": "MW", "COMPONENT_BASE": "pu"}
    for name, entry in modelled.items():
        assert set(entry) == {"groups", "file", "schema", "references", "outputs"}
        assert entry["groups"] == indexed[name]
        properties = entry["schema"]["properties"]
        for attribute, body in properties.items():
            units = body.get("x-unit-discriminator")
            assert units is None or units in properties, f"{name}.{attribute}"
        for reference in _iterate_references(entry["schema"]):
            assert reference.removeprefix("#/definitions/") in registry["definitions"], reference

    # Assert: the output attributes, in fixed natural units
    outputs = {
        (name, attribute): output["unit"]
        for name, entry in modelled.items()
        for attribute, output in entry["outputs"].items()
    }
    assert outputs == {
        ("ThermalStandard", "active_power_dispatch"): "MW",
        ("RenewableDispatch", "active_power_dispatch"): "MW",
        ("HydroDispatch", "active_power_dispatch"): "MW",
        ("Line", "flow"): "MW",
        ("TransformerCircuit", "flow"): "MW",
        ("ACBus", "unserved_power"): "MW",
        ("ACBus", "excess_power"): "MW",
        ("EnergyReservoirStorage", "charge_power"): "MW",
        ("EnergyReservoirStorage", "discharge_power"): "MW",
        ("EnergyReservoirStorage", "energy_stored"): "MWh",
    }
    assert modelled["RenewableNonDispatch"]["outputs"] == {}
    for name, entry in modelled.items():
        assert not set(entry["outputs"]) & set(entry["schema"]["properties"]), name

    # Assert: every other type, with its group and references and nothing more
    others = registry["other_types"]
    assert set(others) == set(indexed) - _MODELLED
    for name, entry in others.items():
        assert entry == {"groups": indexed[name], "references": entry["references"]}, name
    assert others["ThermalMultiStart"]["references"]["bus"] == {"targets": ["ACBus"]}
    assert others["ServiceAssociation"]["references"]["entity_id"] == {"targets": "any"}
    assert "association_id" not in others["SingleTimeSeries"]["references"]
    assert modelled["Line"]["references"]["arc"] == {"targets": ["Arc"]}
    assert "ACBus" in modelled["Arc"]["references"]["from_id"]["targets"]


def _build_schemas(properties: dict[str, Any]) -> Any:
    generator = _generator()
    files: dict[str, Any] = {
        f"openapi-{group}.json": {"components": {"schemas": {}}} for group in generator._GROUPS
    }
    files["openapi-core.json"]["components"]["schemas"]["ThermalStandard"] = {
        "$ref": "core.json#/ThermalStandard"
    }
    files["core.json"] = {
        "ThermalStandard": {"properties": {"id": {"type": "integer"}, **properties}},
        "Feeder": {"type": "integer"},
    }
    return generator._Schemas(files)


@pytest.mark.parametrize(
    "feeder",
    [{"type": "integer"}, {"$ref": "#/Feeder"}, {"allOf": [{"$ref": "#/Feeder"}]}],
    ids=["declared", "through-a-reference", "through-all-of"],
)
def test_an_integer_attribute_with_no_reference_decision_is_refused(
    feeder: dict[str, Any],
) -> None:
    # Arrange
    generator = _generator()
    schemas = _build_schemas({"feeder": feeder})

    # Act / Assert
    with pytest.raises(generator.RegistryError, match=r"ThermalStandard\.feeder"):
        generator.list_references("ThermalStandard", schemas)


def test_a_reference_decision_naming_no_attribute_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    generator = _generator()
    stale = {**generator.REFERENCES_BY_FIELD, ("Line", "feeder"): ("ACBus",)}
    monkeypatch.setattr(generator, "REFERENCES_BY_FIELD", stale)

    # Act / Assert
    with pytest.raises(generator.RegistryError, match=r"Line\.feeder"):
        generator.build_registry(generator.SCHEMAS_ASSET)


def test_an_index_name_that_two_groups_bind_to_different_schemas_is_refused() -> None:
    # Arrange
    generator = _generator()
    files: dict[str, Any] = {
        f"openapi-{group}.json": {"components": {"schemas": {}}} for group in generator._GROUPS
    }
    files["openapi-core.json"]["components"]["schemas"]["Bus"] = {"$ref": "core.json#/Bus"}
    files["openapi-operations.json"]["components"]["schemas"]["Bus"] = {
        "$ref": "operations.json#/Bus"
    }

    # Act / Assert
    with pytest.raises(generator.RegistryError, match="Bus"):
        generator._Schemas(files)


def _write_edited_copy(tmp_path: Path, *, rehash: bool) -> Path:
    generator = _generator()
    document = _committed()
    active_power = document["modelled_types"]["ThermalStandard"]["schema"]["properties"][
        "active_power"
    ]
    active_power["description"] = "Edited by hand."
    if rehash:
        document["content_hash"] = generator.hash_content(document)
    edited = tmp_path / "sienna.gen.json"
    edited.write_text(generator.render(document), encoding="utf-8")
    return edited


def test_the_registry_check_fails_on_a_hand_edit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    generator = _generator()
    monkeypatch.setattr(generator, "OUTPUT", _write_edited_copy(tmp_path, rehash=False))

    # Act
    exit_code = generator.main(["--check"])

    # Assert
    reported = capsys.readouterr().out
    assert exit_code == 1
    assert "by hand" in reported
    assert "modelled_types.ThermalStandard.schema.properties.active_power.description" in reported


def test_an_artefact_out_of_date_with_its_source_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange: the hash matches the content, but the pinned source does not generate it.
    generator = _generator()
    monkeypatch.setattr(generator, "OUTPUT", _write_edited_copy(tmp_path, rehash=True))

    # Act
    exit_code = generator.main(["--check"])

    # Assert
    reported = capsys.readouterr().out
    assert exit_code == 1
    assert "out of date" in reported
    assert "modelled_types.ThermalStandard.schema.properties.active_power.description" in reported


def test_a_missing_artefact_fails_the_check(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    generator = _generator()
    monkeypatch.setattr(generator, "OUTPUT", tmp_path / "absent.json")

    assert generator.main(["--check"]) == 1
    assert "make sienna-registry" in capsys.readouterr().out


def test_the_registry_check_fails_when_the_schema_version_differs_from_the_installed_models(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    generator = _generator()
    monkeypatch.setattr(generator, "read_installed_schema_version", lambda: "0.3.0")

    # Act
    exit_code = generator.main(["--check"])

    # Assert
    reported = capsys.readouterr().out
    assert exit_code == 1
    assert "0.2.0" in reported and "0.3.0" in reported


def test_the_installed_models_read_the_artefacts_schema_version() -> None:
    # The models package writes the version with a leading `v`; the artefact does not.
    generator = _generator()

    installed = generator.read_installed_schema_version()

    assert installed == _committed()["source"]["sienna_schema_version"]


def test_the_sienna_registry_drift_job_runs_the_registry_check() -> None:
    import yaml

    # Arrange
    workflow = REPOSITORY / ".github" / "workflows" / "backend.yml"

    # Act
    jobs = yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"]

    # Assert
    job = jobs.get("sienna-registry-drift")
    assert job is not None, "no sienna-registry-drift job in backend.yml"
    assert job.get("needs") == "versions"
    runs = [str(step.get("run", "")) for step in job["steps"]]
    checks = [
        step
        for step, run in zip(job["steps"], runs, strict=True)
        if "make sienna-registry-check" in run or "make sienna-registry-narrowing-check" in run
    ]
    assert len(checks) == 2, "the drift job must run the drift and the narrowing check"
    assert "--require-baseline" in str(checks[-1]["run"])
    # An `if` on the job, on `versions` or on a check step switches the check off while
    # everything above stays true.
    assert "if" not in job
    assert "if" not in jobs["versions"]
    assert all("if" not in step for step in checks)
