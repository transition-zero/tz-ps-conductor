"""Generate the Sienna registry artefact.

Reads the SiennaSchemas release asset vendored in ``ci_scripts/sienna_schemas``, checks it
against the SHA-256 committed beside it, resolves the six ``openapi-*.json`` index files
to their per-type schema files, and writes a content-hashed JSON registry into
``tz_ps_sienna``: the thirteen modelled types in full, with their output attributes and
every definition they reach, and the group and reference attributes of every other type.
No network access is needed. The check also compares the artefact's schema version with
the installed ``power-openapi-models``.

Usage:
    uv run python ci_scripts/generate_sienna_registry.py          # (re)generate
    uv run python ci_scripts/generate_sienna_registry.py --check  # CI drift check
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import io
import json
import posixpath
import sys
import tarfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
SCHEMAS_ASSET = BACKEND_DIR / "ci_scripts" / "sienna_schemas" / "schemas-v0.2.0.tar.gz"
OUTPUT = (
    BACKEND_DIR / "libs" / "tz_ps_sienna" / "src" / "tz_ps_sienna" / "registry" / "sienna.gen.json"
)
REPOSITORY = "Sienna-Platform/SiennaSchemas"
SCHEMA_VERSION = 1

_ROOT = "schemas"
_GROUPS = ("core", "dynamics", "infrastructure-core", "investments", "operations", "timeseries")

MODELLED_TYPES = (
    "ACBus",
    "Arc",
    "Area",
    "EnergyReservoirStorage",
    "HydroDispatch",
    "Line",
    "LoadZone",
    "PowerLoad",
    "RenewableDispatch",
    "RenewableNonDispatch",
    "ThermalStandard",
    "TransformerCircuit",
    "TwoWindingTransformer",
)

_DISPATCH = {
    "active_power_dispatch": ("MW", "Active power the unit produces in each snapshot."),
}
_FLOW = {
    "flow": (
        "MW",
        "Active power flow in each snapshot, positive from the arc's from bus to its to bus.",
    ),
}
# The schemas hold no results, so the outputs a solve writes are stated here, each in a
# fixed natural unit whatever the component's units attributes say.
OUTPUTS: dict[str, dict[str, tuple[str, str]]] = {
    "ACBus": {
        "unserved_power": (
            "MW",
            "Demand left unserved in each snapshot, through the balance slack a solve with "
            "use_slacks adds at a reference bus. Only a reference bus has it.",
        ),
        "excess_power": (
            "MW",
            "Supply above demand in each snapshot, through the balance slack a solve with "
            "use_slacks adds at a reference bus. Only a reference bus has it.",
        ),
    },
    "EnergyReservoirStorage": {
        "charge_power": ("MW", "Active power the storage takes in each snapshot."),
        "discharge_power": ("MW", "Active power the storage gives in each snapshot."),
        "energy_stored": ("MWh", "Energy the storage holds at the end of each snapshot."),
    },
    "HydroDispatch": _DISPATCH,
    "Line": _FLOW,
    "RenewableDispatch": _DISPATCH,
    "ThermalStandard": _DISPATCH,
    "TransformerCircuit": _FLOW,
}

# A component names another by its integer id, and the schemas do not mark which integer
# attributes are ids, so the references are a hand-kept table. An integer attribute in
# none of the tables below stops generation until it is named. `ANY` is a reference whose
# target can be any component or supplemental attribute: the document gives every one an
# id from one sequence.
ANY = "any"
_TRANSFORMER_CIRCUIT = ("TransformerCircuit",)
_HYDRO_TURBINES = ("HydroPumpTurbine", "HydroTurbine")
REFERENCES_BY_ATTRIBUTE: dict[str, tuple[str, ...] | str] = {
    "ancillary_service_offers": ANY,
    "arc": ("Arc",),
    "area": ("Area",),
    "attribute_id": ANY,
    # FACTSControlDevice's schema describes its `bus` as a bus number; it is treated as an
    # id, as every other `bus` is.
    "bus": ("ACBus",),
    "circuit": _TRANSFORMER_CIRCUIT,
    "component_id": ANY,
    "control_id": ("ReactivePowerSharing", "VoltageDroopControl"),
    "dc_bus": ("DCBus",),
    "downstream_turbines": _HYDRO_TURBINES,
    "dynamic_injector": ANY,
    "electric_load": ANY,
    "end_node": ANY,
    "end_region": ANY,
    "entity_id": ANY,
    "from_area": ("Area",),
    "from_id": ANY,
    "load_zone": ("LoadZone",),
    "monitored_components": ANY,
    "owner_id": ANY,
    "plant_id": (
        "CombinedCycleFractional",
        "HydroPowerPlant",
        "RenewablePowerPlant",
        "ThermalPowerPlant",
    ),
    "primary_circuit": _TRANSFORMER_CIRCUIT,
    "region": ANY,
    "regulated_bus_id": ("ACBus",),
    "renewable_unit": ANY,
    "requirement_id": ANY,
    "secondary_circuit": _TRANSFORMER_CIRCUIT,
    "service_id": ANY,
    "settlement_point_id": ANY,
    "star_bus": ("ACBus",),
    "start_node": ANY,
    "start_region": ANY,
    "storage": ANY,
    "storage_technology": ("StorageTechnology",),
    "supply_technology": ("SupplyTechnology",),
    "tertiary_circuit": _TRANSFORMER_CIRCUIT,
    "thermal_unit": ANY,
    "to_area": ("Area",),
    "to_id": ANY,
    "trading_hub_id": ("TradingHub",),
    "upstream_reservoirs": ("HydroReservoir",),
    "upstream_turbines": _HYDRO_TURBINES,
}
REFERENCES_BY_FIELD: dict[tuple[str, str], tuple[str, ...] | str] = {
    ("Arc", "from_id"): ("ACBus", "DCBus"),
    ("Arc", "to_id"): ("ACBus", "DCBus"),
    ("CombinedCycleAssociation", "plant_id"): ("CombinedCycleBlock",),
}
NOT_REFERENCES = frozenset(
    {
        # A bus number, as power flow data numbers buses, not a component id.
        "bus_control",
        "from_branch_control",
        "number",
        "regulated_bus_number",
        "remote_bus_control",
        "remote_bus_control_1",
        "remote_bus_control_2",
        "remote_bus_control_from",
        "remote_bus_control_to",
        "to_branch_control",
        # The id of a time series association row, which no component holds.
        "active_power_association_id",
        "association_id",
        "fuel_cost_time_series",
        "initial_input_association_id",
        "input_at_zero_association_id",
        "start_up_association_id",
        # Counts, shapes, indexes, years and durations.
        "array_shape",
        "base_year",
        "capital_recovery_period",
        "count",
        "cycle_limits",
        "element_shape",
        "group_index",
        "hrsg_index",
        "inverter_bridges",
        "length",
        "lifetime",
        "load_balance_time_horizon",
        "new_construction_year",
        "number_engaged",
        "number_of_steps",
        "number_of_tap_positions",
        "rectifier_bridges",
        "scenario_count",
        "start_types",
        "table_number",
        "target_year",
        "technology_base_year",
        # Dynamic model gains, codes, flags and switches.
        "K",
        "Lvpl_sw",
        "M_rtf",
        "N_rtf",
        "OEL_Flag",
        "PSS_flags",
        "Rselect",
        "SCL_Flag",
        "SW1_Flag",
        "T1",
        "UEL_Flag",
        "UEL_flags",
        "base_machine",
        "branch_id_control",
        "droop_flag",
        "feedback_flag",
        "fuel_flag",
        "hysteresis_binary_logic",
        "input_code",
        "input_code_1",
        "input_code_2",
        "switch",
        # A market bid's clearing style, an integer enum.
        "curve_multistep",
        "curve_style",
    }
)

Target = tuple[str, str]


class RegistryError(RuntimeError):
    pass


def _expected_sha256(asset: Path) -> str:
    checksum = asset.with_name(asset.name + ".sha256")
    try:
        return checksum.read_text(encoding="utf-8").split()[0]
    except (OSError, IndexError) as exc:
        raise RegistryError(f"cannot read the SHA-256 of {asset.name} from {checksum}") from exc


def _validate_checksum(asset: Path, body: bytes) -> None:
    expected = _expected_sha256(asset)
    actual = hashlib.sha256(body).hexdigest()
    if actual != expected:
        raise RegistryError(
            f"{asset} has SHA-256 {actual}, but {asset.name}.sha256 records {expected}"
        )


def read_schema_files(asset: Path) -> dict[str, Any]:
    """Every JSON file in the asset, parsed, keyed by its path below ``schemas/``."""
    body = asset.read_bytes()
    _validate_checksum(asset, body)
    files: dict[str, Any] = {}
    with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as archive:
        for member in archive.getmembers():
            path = posixpath.normpath(member.name)
            if not member.isfile() or not path.startswith(f"{_ROOT}/"):
                continue
            if not path.endswith(".json"):
                continue
            stream = archive.extractfile(member)
            assert stream is not None
            files[path.removeprefix(f"{_ROOT}/")] = json.loads(stream.read())
    return files


def _read_index(files: Mapping[str, Any], group: str) -> dict[str, Any]:
    name = f"openapi-{group}.json"
    if name not in files:
        raise RegistryError(f"the asset holds no {name}")
    index: dict[str, Any] = files[name]
    return index


def read_schema_version(files: Mapping[str, Any]) -> str:
    versions = {group: str(_read_index(files, group)["info"]["version"]) for group in _GROUPS}
    found = set(versions.values())
    if len(found) != 1:
        raise RegistryError(f"the index files disagree on the schema version: {versions}")
    return found.pop()


def list_groups(files: Mapping[str, Any]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    for group in _GROUPS:
        for name in _read_index(files, group)["components"]["schemas"]:
            groups.setdefault(name, []).append(group)
    return dict(sorted(groups.items()))


def _resolve(base: str, reference: str) -> Target:
    """A reference as the file below ``schemas/`` and the fragment it names."""
    file_part, _, fragment = reference.partition("#")
    path = (
        posixpath.normpath(posixpath.join(posixpath.dirname(base), file_part))
        if file_part
        else base
    )
    return path, fragment.rstrip("/")


class _Schemas:
    """The asset's files, with each index name bound to the schema it names."""

    def __init__(self, files: Mapping[str, Any]) -> None:
        self.files = files
        self.targets: dict[str, Target] = {}
        self.names: dict[Target, str] = {}
        for group in _GROUPS:
            index = f"openapi-{group}.json"
            for name, entry in _read_index(files, group)["components"]["schemas"].items():
                target = _resolve(index, entry["$ref"])
                if self.names.setdefault(target, name) != name:
                    raise RegistryError(f"{target} is named both {self.names[target]} and {name}")
                if self.targets.setdefault(name, target) != target:
                    raise RegistryError(f"{name} names both {self.targets[name]} and {target}")

    def read(self, target: Target) -> Any:
        path, fragment = target
        if path not in self.files:
            raise RegistryError(f"no file {path} in the asset")
        node = self.files[path]
        for token in [part for part in fragment.split("/") if part]:
            node = node[token.replace("~1", "/").replace("~0", "~")]
        return node

    def get_name(self, base: str, reference: str) -> str:
        target = _resolve(base, reference)
        if target not in self.names:
            raise RegistryError(f"{reference} in {base} names a schema no index file declares")
        return self.names[target]


class _Rewriter:
    """Copies a schema with every reference pointing into the artefact's definitions,
    and gathers the definitions it reaches."""

    def __init__(self, schemas: _Schemas) -> None:
        self.schemas = schemas
        self.definitions: dict[str, Any] = {}
        self._pending: list[str] = []

    def rewrite(self, node: Any, base: str) -> Any:
        if isinstance(node, list):
            return [self.rewrite(value, base) for value in node]
        if not isinstance(node, dict):
            return node
        copied: dict[str, Any] = {}
        for key, value in node.items():
            if key in ("$schema", "$defs"):
                continue
            if key == "$ref":
                copied[key] = self._point(base, value)
            elif key == "discriminator":
                copied[key] = self._rewrite_discriminator(value, base)
            else:
                copied[key] = self.rewrite(value, base)
        return copied

    def _rewrite_discriminator(self, discriminator: dict[str, Any], base: str) -> Any:
        copied = dict(discriminator)
        if "mapping" in copied:
            copied["mapping"] = {
                tag: self._point(base, reference) for tag, reference in copied["mapping"].items()
            }
        if "defaultMapping" in copied:
            copied["defaultMapping"] = self._point(base, copied["defaultMapping"])
        return copied

    def _point(self, base: str, reference: str) -> str:
        name = self.schemas.get_name(base, reference)
        if name not in self.definitions and name not in self._pending:
            self._pending.append(name)
        return f"#/definitions/{name}"

    def gather_definitions(self) -> dict[str, Any]:
        while self._pending:
            name = self._pending.pop()
            target = self.schemas.targets[name]
            self.definitions[name] = None
            self.definitions[name] = self.rewrite(self.schemas.read(target), target[0])
        return dict(sorted(self.definitions.items()))


def _holds_integer(
    body: Mapping[str, Any], base: str, schemas: _Schemas, seen: frozenset[Target] = frozenset()
) -> bool:
    if "$ref" in body:
        target = _resolve(base, body["$ref"])
        definition = schemas.read(target)
        if (
            target not in seen
            and isinstance(definition, dict)
            and _holds_integer(definition, target[0], schemas, seen | {target})
        ):
            return True
    declared = body.get("type")
    if declared == "integer" or (isinstance(declared, list) and "integer" in declared):
        return True
    branches = [
        body.get("items"),
        *body.get("allOf", ()),
        *body.get("anyOf", ()),
        *body.get("oneOf", ()),
    ]
    return any(
        isinstance(branch, dict) and _holds_integer(branch, base, schemas, seen)
        for branch in branches
    )


def _find_targets(type_name: str, attribute: str) -> tuple[str, ...] | str | None:
    if (type_name, attribute) in REFERENCES_BY_FIELD:
        return REFERENCES_BY_FIELD[(type_name, attribute)]
    if attribute in REFERENCES_BY_ATTRIBUTE:
        return REFERENCES_BY_ATTRIBUTE[attribute]
    if attribute in NOT_REFERENCES:
        return None
    raise RegistryError(
        f"{type_name}.{attribute} holds an integer, and the generator does not say whether it "
        "is a reference: name it in REFERENCES_BY_ATTRIBUTE, REFERENCES_BY_FIELD or "
        "NOT_REFERENCES"
    )


def list_references(type_name: str, schemas: _Schemas) -> dict[str, dict[str, Any]]:
    target = schemas.targets[type_name]
    references: dict[str, dict[str, Any]] = {}
    for attribute, body in (schemas.read(target).get("properties") or {}).items():
        if (
            attribute == "id"
            or not isinstance(body, dict)
            or not _holds_integer(body, target[0], schemas)
        ):
            continue
        targets = _find_targets(type_name, attribute)
        if targets is not None:
            references[attribute] = {
                "targets": targets if isinstance(targets, str) else list(targets)
            }
    return references


def _list_fields(schemas: _Schemas) -> set[tuple[str, str]]:
    return {
        (name, attribute)
        for name, target in schemas.targets.items()
        for attribute in (schemas.read(target).get("properties") or {})
    }


def _list_named_targets() -> list[str]:
    listed = [*REFERENCES_BY_ATTRIBUTE.values(), *REFERENCES_BY_FIELD.values()]
    return [target for targets in listed if not isinstance(targets, str) for target in targets]


def _validate_reference_tables(schemas: _Schemas) -> None:
    fields = _list_fields(schemas)
    attributes = {attribute for _, attribute in fields}
    stale = [f"{name}.{attribute}" for name, attribute in REFERENCES_BY_FIELD.keys() - fields]
    stale += sorted({*REFERENCES_BY_ATTRIBUTE, *NOT_REFERENCES} - attributes)
    stale += [
        f"target {target}" for target in _list_named_targets() if target not in schemas.targets
    ]
    if stale:
        raise RegistryError(
            f"the reference tables name what the schemas do not hold: {sorted(set(stale))}"
        )


def _describe_modelled(
    name: str, schemas: _Schemas, rewriter: _Rewriter, groups: list[str]
) -> dict[str, Any]:
    target = schemas.targets[name]
    schema = schemas.read(target)
    return {
        "groups": groups,
        "file": target[0],
        "schema": rewriter.rewrite(schema, target[0]),
        "references": list_references(name, schemas),
        "outputs": {
            attribute: {"unit": unit, "description": description}
            for attribute, (unit, description) in OUTPUTS.get(name, {}).items()
        },
    }


def _describe_others(
    names: Iterable[str], schemas: _Schemas, groups: Mapping[str, list[str]]
) -> dict[str, Any]:
    return {
        name: {
            "groups": groups[name],
            "references": list_references(name, schemas),
        }
        for name in names
    }


def hash_content(registry: Mapping[str, Any]) -> str:
    """The sha256 of the registry's canonical JSON, excluding the hash itself."""
    payload = {key: value for key, value in registry.items() if key != "content_hash"}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build_registry(asset: Path) -> dict[str, Any]:
    files = read_schema_files(asset)
    version = read_schema_version(files)
    schemas = _Schemas(files)
    groups = list_groups(files)
    missing = sorted(set(MODELLED_TYPES) - set(groups))
    if missing:
        raise RegistryError(f"no index file declares the modelled types {missing}")
    _validate_reference_tables(schemas)
    rewriter = _Rewriter(schemas)
    modelled = {
        name: _describe_modelled(name, schemas, rewriter, groups[name]) for name in MODELLED_TYPES
    }
    others = [name for name in groups if name not in modelled]
    registry: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "source": {
            "repository": REPOSITORY,
            "tag": f"v{version}",
            "asset": asset.name,
            "asset_sha256": _expected_sha256(asset),
            "sienna_schema_version": version,
        },
        "modelled_types": modelled,
        "other_types": _describe_others(others, schemas, groups),
        "definitions": rewriter.gather_definitions(),
    }
    registry["content_hash"] = hash_content(registry)
    return registry


def render(registry: Mapping[str, Any]) -> str:
    return json.dumps(registry, indent=2) + "\n"


def _list_children(expected: Any, actual: Any, path: str) -> list[tuple[Any, Any, str]] | None:
    if isinstance(expected, dict) and isinstance(actual, dict):
        keys = [*expected, *(key for key in actual if key not in expected)]
        return [
            (expected.get(key), actual.get(key), f"{path}.{key}" if path else key)
            for key in keys
            if key != "content_hash"
        ]
    if isinstance(expected, list) and isinstance(actual, list) and len(expected) == len(actual):
        return [
            (left, right, f"{path}[{position}]")
            for position, (left, right) in enumerate(zip(expected, actual, strict=True))
        ]
    return None


def find_first_difference(expected: Any, actual: Any, path: str = "") -> str | None:
    """The dotted path of the first place two documents differ, or None when they agree."""
    children = _list_children(expected, actual, path)
    if children is None:
        return None if expected == actual else (path or "the whole document")
    found = (find_first_difference(*child) for child in children)
    return next((difference for difference in found if difference is not None), None)


def check(registry: Mapping[str, Any]) -> int:
    """Compare the committed artefact with ``registry``; return an exit code.

    The recorded content hash is checked first, so a hand edit is reported as one
    rather than as an artefact that is merely out of date.
    """
    if not OUTPUT.exists():
        print(f"{OUTPUT} does not exist; run `make sienna-registry`.")
        return 1
    current = OUTPUT.read_text(encoding="utf-8")
    document = json.loads(current)
    version = registry["source"]["sienna_schema_version"]
    drift = find_first_difference(registry, document)
    if document.get("content_hash") != hash_content(document):
        print(
            f"{OUTPUT}: the content hash does not match its content, so it was edited by hand, "
            f"first at {drift}. Run `make sienna-registry` rather than editing it."
        )
        return 1
    if current != render(registry):
        print(
            f"{OUTPUT} is out of date for SiennaSchemas {version}, first at {drift}; "
            "run `make sienna-registry`."
        )
        return 1
    print(f"{OUTPUT} is up to date for SiennaSchemas {version}.")
    return 0


def read_installed_schema_version() -> str:
    models = importlib.import_module("power_openapi_models")
    return str(models.__schema_version__).removeprefix("v")


def check_installed_models(registry: Mapping[str, Any]) -> int:
    artefact = registry["source"]["sienna_schema_version"]
    installed = read_installed_schema_version()
    if artefact != installed:
        print(
            f"schema version skew: the registry artefact was generated from SiennaSchemas "
            f"{artefact}, but the installed power-openapi-models reads {installed}. Vendor "
            f"the SiennaSchemas release for {installed} and run `make sienna-registry`, or "
            "align the power-openapi-models pin."
        )
        return 1
    print(f"registry artefact and power-openapi-models agree on schema {artefact}.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate the Sienna registry.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="check the committed artefact matches the vendored schemas, without writing",
    )
    args = parser.parse_args(argv)

    registry = build_registry(SCHEMAS_ASSET)
    if args.check:
        drift = check(registry)
        skew = check_installed_models(registry)
        return drift or skew

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(render(registry), encoding="utf-8")
    version = registry["source"]["sienna_schema_version"]
    counted = len(registry["modelled_types"]) + len(registry["other_types"])
    print(f"wrote {OUTPUT} ({counted} types, schema {version})")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except RegistryError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(2)
